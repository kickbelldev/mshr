//! 지도를 읽고 화면으로 바꾸는 Node 프로그램(bridge/main.ts)을 띄우고 한 줄씩 주고받는다.

use std::{
    env,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command as Process, Stdio},
};

use anyhow::{Context as _, Result, bail};
use futures::channel::mpsc;

use crate::scene::{Command, Output};

pub struct Bridge {
    child: Child,
    input: ChildStdin,
}

impl Bridge {
    /// 받은 것은 채널로 온다. 다리가 끝나면 채널이 닫힌다.
    pub fn start(project: Option<PathBuf>) -> Result<(Self, mpsc::UnboundedReceiver<Output>)> {
        let files = Files::find()?;
        let mut process = Process::new(node()?);
        process.arg(&files.bridge).arg(&files.msh).env("MSHR_LANGUAGE", crate::words::language().code());
        if let Some(project) = project {
            process.arg(project);
        }
        let mut child = process
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .context(say!("could not start Node.js"))?;
        let input = child.stdin.take().context("no stdin")?;
        let output = child.stdout.take().context("no stdout")?;
        let (send, receive) = mpsc::unbounded();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                match serde_json::from_str(&line) {
                    Ok(message) => {
                        if send.unbounded_send(message).is_err() {
                            return;
                        }
                    }
                    Err(error) => eprintln!("mshr: unreadable line from the bridge: {error}"),
                }
            }
        });
        Ok((Self { child, input }, receive))
    }

    pub fn send(&mut self, command: &Command) {
        let written = serde_json::to_string(command)
            .map_err(anyhow::Error::from)
            .and_then(|line| Ok(writeln!(self.input, "{line}")?));
        if let Err(error) = written {
            eprintln!("mshr: could not reach the bridge: {error}");
        }
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.child.kill().ok();
        self.child.wait().ok();
    }
}

struct Files {
    bridge: PathBuf,
    msh: PathBuf,
}

impl Files {
    /// 묶은 앱에서는 Contents/Resources, 저장소에서는 빌드한 자리.
    fn find() -> Result<Self> {
        let exe = env::current_exe()?;
        let packed = exe.parent().and_then(Path::parent).map(|contents| contents.join("Resources"));
        let source = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut choices = vec![];
        if let Some(packed) = packed {
            choices.push(Self { bridge: packed.join("bridge.mjs"), msh: packed.join("msh.mjs") });
        }
        choices.push(Self { bridge: source.join("dist/bridge.mjs"), msh: source.join("../cli/dist/index.js") });
        for files in choices {
            if files.bridge.is_file() && files.msh.is_file() {
                return Ok(files);
            }
        }
        bail!("the app is not built: run pnpm build at the repository root")
    }
}

/// Finder에서 연 앱은 셸의 PATH를 받지 못한다. nvm 등으로 깐 Node는 로그인 셸에 물어 찾는다.
fn node() -> Result<PathBuf> {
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
