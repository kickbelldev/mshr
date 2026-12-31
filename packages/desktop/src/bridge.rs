//! 백본(bridge/main.ts의 Node 프로그램)에 붙어 한 줄씩 주고받는다. 도는 백본이 없으면 띄운다.
//! 백본은 이 앱과 따로 돌아, 창을 닫아도 예약과 끝난 일을 돌본다. 규격은 README의 "창과 백본의 규격"에 있다.

use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    net::Shutdown,
    os::unix::{fs::MetadataExt, net::UnixStream, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command as Process, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context as _, Result, bail};
use futures::channel::mpsc;
use serde::Serialize;

use crate::{lib::{home::place, words}, wire::Output};

/// 백본이 뜨거나, 앞 판의 백본이 하던 일을 마치고 물러나기를 기다리는 동안.
const PATIENCE: Duration = Duration::from_secs(30);
/// 기록이 이보다 커지면 새로 적는다.
const LOG_MAX: u64 = 1 << 20;

/// 앱이 백본에 보내는 한 줄. 기능마다 하나씩 자기 wire.rs에 적는다.
pub trait Sent: Serialize {}

/// 백본으로 가는 길. 놓으면 끊긴다. 백본과 거기서 하던 일은 그대로 있다.
pub struct Bridge(Arc<Mutex<Link>>);

enum Link {
    /// 아직 붙지 못했다. 그동안 보낸 것.
    Waiting(Vec<String>),
    Open(UnixStream),
    Closed,
}

impl Bridge {
    /// 받은 것은 채널로 온다. 붙지 못했거나 끊겼으면 까닭을 보내고 채널을 닫는다. 까닭이 없으면 백본이 그냥 끝난 것이다.
    pub fn start(project: Option<PathBuf>) -> Result<(Self, mpsc::UnboundedReceiver<Result<Output>>)> {
        let home = Home::find()?;
        let link = Arc::new(Mutex::new(Link::Waiting(vec![])));
        let (send, receive) = mpsc::unbounded();
        let mine = link.clone();
        thread::spawn(move || {
            let heard = home.reach(project).and_then(|(stream, lines)| {
                open(&mine, stream)?;
                Ok(lines)
            });
            match heard {
                Ok(lines) => {
                    for line in lines.lines().map_while(Result::ok) {
                        match serde_json::from_str(&line) {
                            Ok(message) => {
                                if send.unbounded_send(Ok(message)).is_err() {
                                    return;
                                }
                            }
                            Err(error) => eprintln!("mshr: unreadable line from the backbone: {error}"),
                        }
                    }
                }
                Err(error) => {
                    send.unbounded_send(Err(error)).ok();
                }
            }
        });
        Ok((Self(link), receive))
    }

    pub fn send(&mut self, command: &impl Sent) {
        let line = match serde_json::to_string(command) {
            Ok(line) => line,
            Err(error) => return eprintln!("mshr: could not write a command: {error}"),
        };
        match &mut *self.0.lock().unwrap() {
            Link::Waiting(lines) => lines.push(line),
            Link::Open(stream) => {
                if let Err(error) = writeln!(stream, "{line}") {
                    eprintln!("mshr: could not reach the backbone: {error}");
                }
            }
            Link::Closed => {}
        }
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        if let Link::Open(stream) = std::mem::replace(&mut *self.0.lock().unwrap(), Link::Closed) {
            stream.shutdown(Shutdown::Both).ok();
        }
    }
}

/// 붙었다. 기다리는 동안 보낸 것부터 보낸다.
fn open(link: &Mutex<Link>, mut stream: UnixStream) -> Result<()> {
    let mut link = link.lock().unwrap();
    match std::mem::replace(&mut *link, Link::Closed) {
        Link::Waiting(lines) => {
            for line in lines {
                writeln!(stream, "{line}")?;
            }
            *link = Link::Open(stream);
        }
        // 붙기도 전에 창이 닫혔다.
        _ => stream.shutdown(Shutdown::Both)?,
    }
    Ok(())
}

/// 창 없이 백본만 띄운다. 먼저 도는 것이 있으면 새로 띄운 것은 그냥 끝난다.
pub fn spawn() -> Result<()> {
    Home::find()?.spawn().map(drop)
}

/// 백본을 만나고 띄우는 데 필요한 것.
struct Home {
    files: Files,
    node: PathBuf,
    socket: PathBuf,
    log: PathBuf,
    /// 이 앱에 실린 백본의 판. 다르면 먼저 돌던 백본이 물러난다.
    build: String,
}

#[derive(Serialize)]
struct Hello<'a> {
    build: &'a str,
    language: &'static str,
    project: Option<PathBuf>,
}

impl Home {
    fn find() -> Result<Self> {
        let files = Files::find()?;
        let build = [&files.bridge, &files.msh].map(|path| stamp(path)).into_iter().collect::<Result<Vec<_>>>()?.join(" ");
        let at = |name| place(name).context("no home folder");
        Ok(Self { node: node()?, socket: at("backbone.sock")?, log: at("backbone.log")?, build, files })
    }

    /// 도는 백본에 붙는다. 없으면 띄우고, 판이 다르면 물러나기를 기다렸다가 띄운다.
    fn reach(&self, project: Option<PathBuf>) -> Result<(UnixStream, BufReader<UnixStream>)> {
        let hello = serde_json::json!({ "hello": Hello { build: &self.build, language: words::language().code(), project } });
        let until = Instant::now() + PATIENCE;
        let mut started: Option<Child> = None;
        loop {
            if let Ok(stream) = UnixStream::connect(&self.socket) {
                if let Ok(lines) = greet(&stream, &hello) {
                    // 이 앱보다 먼저 끝나면 거둔다. 거두지 않으면 아직 도는 것으로 보여 다시 띄우지 못한다.
                    if let Some(mut child) = started {
                        thread::spawn(move || child.wait());
                    }
                    return Ok((stream, lines));
                }
            } else {
                match started.as_mut().map(|child| child.try_wait()).transpose()?.flatten() {
                    Some(status) if !status.success() => return Err(self.silent()),
                    // 먼저 도는 백본이 아직 물러나는 중이라, 띄운 것이 그냥 끝났다.
                    Some(_) => started = None,
                    None => {}
                }
                if started.is_none() {
                    started = Some(self.spawn()?);
                }
            }
            if Instant::now() > until {
                return Err(self.silent());
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    fn silent(&self) -> anyhow::Error {
        anyhow::anyhow!("{}", say!("The background part of mshr did not start. What went wrong is written in {file}.", file = self.log.display()))
    }

    fn spawn(&self) -> Result<Child> {
        fs::create_dir_all(self.log.parent().context("no folder for the log")?)?;
        let small = fs::metadata(&self.log).is_ok_and(|file| file.len() < LOG_MAX);
        let log = fs::OpenOptions::new().create(true).write(true).append(small).truncate(!small).open(&self.log)?;
        Process::new(&self.node)
            .arg(&self.files.bridge)
            .arg(&self.files.msh)
            .arg(&self.build)
            .arg(env::current_exe()?)
            .arg(words::language().code())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log)
            // 앱이나 터미널을 끌 때 함께 꺼지지 않는다.
            .process_group(0)
            .spawn()
            .context(say!("could not start Node.js"))
    }
}

/// 인사하고, 받아 주는지 듣는다. 물러나는 백본은 답하지 않고 끊는다.
fn greet(stream: &UnixStream, hello: &serde_json::Value) -> Result<BufReader<UnixStream>> {
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut to = stream;
    writeln!(to, "{hello}")?;
    let mut lines = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    lines.read_line(&mut line)?;
    if serde_json::from_str::<serde_json::Value>(&line)?.get("welcome").is_none() {
        bail!("not welcome");
    }
    stream.set_read_timeout(None)?;
    Ok(lines)
}

/// 파일이 바뀌었는지 가리는 글.
fn stamp(path: &Path) -> Result<String> {
    let (at, file) = (fs::canonicalize(path)?, fs::metadata(path)?);
    Ok(format!("{}:{}:{}.{}", at.display(), file.len(), file.mtime(), file.mtime_nsec()))
}

struct Files {
    bridge: PathBuf,
    msh: PathBuf,
}

impl Files {
    /// 묶은 앱에서는 Contents/Resources, 저장소에서는 빌드한 자리.
    fn find() -> Result<Self> {
        let mut choices = vec![];
        if let Some(resources) = packed("Resources") {
            choices.push(Self { bridge: resources.join("bridge.mjs"), msh: resources.join("lib/msh.mjs") });
        }
        if let Some(source) = source() {
            choices.push(Self { bridge: source.join("dist/bridge.mjs"), msh: source.join("../cli/dist/index.js") });
        }
        for files in choices {
            if files.bridge.is_file() && files.msh.is_file() {
                return Ok(files);
            }
        }
        bail!("the app is not built: run pnpm build at the repository root")
    }
}

/// 묶은 앱의 Contents 안에 있는 폴더.
fn packed(dir: &str) -> Option<PathBuf> {
    Some(env::current_exe().ok()?.parent()?.parent()?.join(dir))
}

/// 저장소의 packages/desktop. cargo run이 알려 주고, 빌드한 파일을 바로 띄웠으면 target에서 올라가며 찾는다.
/// 컴파일할 때의 경로를 박아 두지 않는다: 나눠주는 앱에 만든 사람의 홈 폴더 이름이 남는다.
fn source() -> Option<PathBuf> {
    env::var_os("CARGO_MANIFEST_DIR").map(PathBuf::from).or_else(|| {
        let exe = env::current_exe().ok()?;
        exe.ancestors().find(|dir| dir.join("dist/bridge.mjs").is_file()).map(PathBuf::from)
    })
}

/// 묶은 앱에 실은 라이선스 고지. 저장소에서 띄웠으면 없다.
pub fn notices() -> Option<PathBuf> {
    packed("Resources").map(|dir| dir.join("THIRD-PARTY-NOTICES.txt")).filter(|path| path.is_file())
}

/// 묶은 앱은 함께 실은 Node를 쓴다. 저장소에서 띄웠으면 이 컴퓨터의 것을 찾는다: nvm 등으로 깐 Node는 로그인 셸에 물어야 나온다.
fn node() -> Result<PathBuf> {
    if let Some(path) = packed("Helpers").map(|dir| dir.join("node")).filter(|path| path.is_file()) {
        return Ok(path);
    }
    if let Some(path) = env::var_os("MSHR_NODE") {
        return Ok(path.into());
    }
    let new_enough = |path: &Path| {
        Process::new(path).arg("--version").output().ok().and_then(|out| {
            let text = String::from_utf8(out.stdout).ok()?;
            text.trim().strip_prefix('v')?.split('.').next()?.parse::<u32>().ok()
        }) >= Some(24)
    };
    if let Some(paths) = env::var_os("PATH") {
        for dir in env::split_paths(&paths) {
            let path = dir.join("node");
            if path.is_file() && new_enough(&path) {
                return Ok(path);
            }
        }
    }
    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    if let Ok(out) = Process::new(shell).args(["-lic", "command -v node"]).stdin(Stdio::null()).output() {
        // 셸 설정이 다른 글을 찍을 수 있어 마지막 줄만 본다.
        let text = String::from_utf8_lossy(&out.stdout);
        if let Some(path) = text.lines().rev().map(str::trim).find(|line| line.starts_with('/')).map(PathBuf::from)
            && new_enough(&path)
        {
            return Ok(path);
        }
    }
    bail!("{}", say!("Node.js 24 or newer was not found. Install it, or set MSHR_NODE to its path."))
}
