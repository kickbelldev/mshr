//! 할 말에 붙이는 그림과 파일. 고르거나, 끌어다 놓거나, 붙여 넣는다. 보내면 백본이 작업의 폴더로 옮겨 둔다 (bridge/entities/lead/attach.ts의 attach).

use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context as _, Result};
use gpui::{ClipboardEntry, ClipboardItem, Context, Div, Entity, ExternalPaths, ObjectFit, PathPromptOptions, SharedString, Stateful, div, img, prelude::*, px};

use crate::{
    app::Desk,
    lib::{
        home,
        input::{Input, Pasted},
        parts::{CLIP, CLOSE, FILE, Hint, icon, plain},
        theme::Theme,
    },
};

/// 아직 보내지 않은 것.
#[derive(Default)]
pub struct Attached {
    files: Vec<SharedString>,
    /// 붙이지 못한 까닭
    refused: Option<SharedString>,
}

impl From<Vec<SharedString>> for Attached {
    fn from(files: Vec<SharedString>) -> Self {
        Self { files, refused: None }
    }
}

impl Attached {
    pub fn files(&self) -> &[SharedString] {
        &self.files
    }
}

const PICTURES: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];

impl Desk {
    pub fn unsent_files(&self, key: &str) -> &[SharedString] {
        self.talk.attached.get(key).map_or(&[], |attached| &attached.files)
    }

    pub fn take_files(&mut self, key: &str) -> Vec<SharedString> {
        self.talk.attached.remove(key).unwrap_or_default().files
    }

    /// 붙인 뒤에 사라진 파일은 떼고 알린다. 그런 것이 있었으면 참.
    pub fn lost_files(&mut self, key: &str, cx: &mut Context<Self>) -> bool {
        let Some(attached) = self.talk.attached.get_mut(key) else { return false };
        let before = attached.files.len();
        attached.files.retain(|file| Path::new(file.as_ref()).is_file());
        let lost = attached.files.len() < before;
        if lost {
            attached.refused = Some(say!("A file you attached is no longer there. Check and send again.").into());
            cx.notify();
        }
        lost
    }

    fn attach(&mut self, key: &SharedString, files: Result<Vec<PathBuf>>, cx: &mut Context<Self>) {
        let attached = self.talk.attached.entry(key.clone()).or_default();
        attached.refused = None;
        match files {
            Ok(files) => {
                for file in files {
                    if !file.is_file() {
                        attached.refused = Some(say!("Only files can be attached.").into());
                        continue;
                    }
                    let file = SharedString::from(file.to_string_lossy().into_owned());
                    if !attached.files.contains(&file) {
                        attached.files.push(file);
                    }
                }
            }
            Err(error) => attached.refused = Some(format!("{error:#}").into()),
        }
        cx.notify();
    }

    fn choose_files(&mut self, key: SharedString, cx: &mut Context<Self>) {
        let chosen = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: Some(say!("Attach").into()) });
        cx.spawn(async move |this, cx| {
            let files = match chosen.await {
                Ok(Ok(Some(files))) => Ok(files),
                Ok(Err(error)) => Err(error),
                _ => return,
            };
            this.update(cx, |this, cx| this.attach(&key, files, cx)).ok();
        })
        .detach();
    }

    pub fn clip(&self, key: &SharedString, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let key = key.clone();
        plain("clip", CLIP, theme)
            .tooltip(|_, cx| Hint::view(say!("Attach images or files"), cx))
            .on_click(cx.listener(move |this, _, _, cx| this.choose_files(key.clone(), cx)))
    }

    /// 여기에 끌어다 놓은 파일을 받는다.
    pub fn catch<E: InteractiveElement>(&self, place: E, key: &SharedString, theme: &Theme, cx: &mut Context<Self>) -> E {
        let (key, edge) = (key.clone(), theme.ink);
        place
            .drag_over::<ExternalPaths>(move |style, _, _, _| style.border_color(edge))
            .on_drop(cx.listener(move |this, dropped: &ExternalPaths, _, cx| this.attach(&key, Ok(dropped.paths().to_vec()), cx)))
    }

    /// 붙인 것들. 그림은 작게 보이고, 나머지는 이름으로 보인다.
    pub fn attached(&self, key: &SharedString, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let attached = self.talk.attached.get(key).filter(|attached| !attached.files.is_empty() || attached.refused.is_some())?;
        let files = attached.files.iter().enumerate().map(|(i, file)| {
            let path = Path::new(file.as_ref());
            let picture = path.extension().is_some_and(|kind| PICTURES.contains(&kind.to_string_lossy().to_lowercase().as_str()));
            let name = SharedString::from(path.file_name().unwrap_or_default().to_string_lossy().into_owned());
            let card = div().h(px(48.)).rounded(px(8.)).border_1().border_color(theme.line_strong).bg(theme.sunken).overflow_hidden();
            let card = if picture {
                card.w(px(60.)).child(img(path).size_full().rounded(px(7.)).object_fit(ObjectFit::Cover))
            } else {
                card.flex().items_center().gap(px(8.)).max_w(px(220.)).px(px(12.)).bg(theme.panel).text_size(px(13.)).line_height(px(20.)).child(icon(FILE, 15., 1.8, theme.muted)).child(div().min_w_0().truncate().child(name.clone()))
            };
            let (key, gone) = (key.clone(), file.clone());
            let remove = div()
                .id(("detach", i))
                .absolute()
                .top(px(-7.))
                .right(px(-7.))
                .flex()
                .items_center()
                .justify_center()
                .size(px(18.))
                .rounded_full()
                .bg(theme.ink)
                .cursor_pointer()
                .child(icon(CLOSE, 11., 3., theme.panel))
                .on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(attached) = this.talk.attached.get_mut(&key) {
                        attached.files.retain(|file| *file != gone);
                        attached.refused = None;
                    }
                    cx.notify();
                }));
            div().id(("attached", i)).relative().flex_none().tooltip(move |_, cx| Hint::view(name.clone(), cx)).child(card).child(remove)
        });
        let refused = attached.refused.clone().map(|why| div().text_size(px(12.)).line_height(px(17.)).text_color(theme.fail).child(why));
        Some(div().flex().flex_col().gap(px(8.)).when(!attached.files.is_empty(), |this| this.child(div().flex().flex_wrap().gap(px(12.)).children(files))).children(refused))
    }
}

/// 이 칸에 붙여 넣은 그림과 파일을 받는다.
pub fn accept_pastes(key: SharedString, input: &Entity<Input>, cx: &mut Context<Desk>) {
    cx.subscribe(input, move |this, _, Pasted(item), cx| this.attach(&key, files_in(item), cx)).detach();
}

/// 붙여 넣은 것에 든 파일. 파일이 아니라 그림이면(화면을 찍은 것) 파일로 적어 둔다.
fn files_in(item: &ClipboardItem) -> Result<Vec<PathBuf>> {
    let files: Vec<PathBuf> = item.entries().iter().filter_map(|entry| if let ClipboardEntry::ExternalPaths(paths) = entry { Some(paths.paths()) } else { None }).flatten().cloned().collect();
    if !files.is_empty() {
        return Ok(files);
    }
    let picture = item.entries().iter().find_map(|entry| if let ClipboardEntry::Image(image) = entry { Some(image) } else { None });
    picture.map(save).transpose().map(|file| file.into_iter().collect())
}

fn pasted() -> Option<PathBuf> {
    home::place("pasted")
}

fn save(image: &gpui::Image) -> Result<PathBuf> {
    let folder = pasted().context("no home folder")?;
    fs::create_dir_all(&folder)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    let file = folder.join(format!("image-{now}.{}", image.format.extension()));
    fs::write(&file, &image.bytes)?;
    Ok(file)
}

/// 보냈거나 뺀 그림은 더 필요 없다. 다른 창이 막 붙인 것일 수 있어 하루가 지난 것만 지운다.
pub fn sweep(keeping: &[&SharedString]) {
    let old = |file: &Path| fs::metadata(file).and_then(|about| about.modified()).is_ok_and(|at| at.elapsed().is_ok_and(|age| age > Duration::from_secs(24 * 60 * 60)));
    for file in pasted().and_then(|folder| fs::read_dir(folder).ok()).into_iter().flatten().flatten().map(|entry| entry.path()) {
        if old(&file) && !keeping.iter().any(|kept| Path::new(kept.as_ref()) == file) {
            fs::remove_file(file).ok();
        }
    }
}
