//! 프로젝트 화면: 이름과, 함께 다룰 저장소나 폴더, 폴더마다의 준비 명령. 폴더에는 아무것도 적지 않는다.

use gpui::{AnyElement, Context, Entity, Focusable, FontWeight, PathPromptOptions, SharedString, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        board,
        projects::wire::{Command, Folder, Member, Project},
        settings::{FLAGS, Flag},
    },
    lib::{
        input::{Input, Submitted},
        parts::{CLOSE, FOLDER, PLUS, Hint, button, icon, plain, primary},
        theme::{MONO, Theme},
        words,
    },
    screen::Screen,
    wire::Works,
};

/// 만든 뒤에 할 일.
#[derive(Clone)]
pub enum Next {
    /// 이 프로젝트에 일을 맡긴다.
    Compose,
    /// 이 프로젝트를 본다.
    Open,
    /// 이 작업을 여기로 옮긴다.
    Move(SharedString),
    Back,
}

struct Row {
    folder: Folder,
    setup: Entity<Input>,
}

pub struct Editor {
    /// 없으면 새 프로젝트다.
    id: Option<SharedString>,
    name: Entity<Input>,
    folders: Vec<Row>,
    /// FLAGS의 차례로, 이 프로젝트에서 따로 고른 것. None이면 기본값을 따른다.
    flags: [Option<bool>; FLAGS.len()],
    next: Next,
    /// 지울지 한 번 더 묻는다.
    removing: bool,
    error: Option<&'static str>,
}

impl Desk {
    pub fn new_project(&mut self, folders: Vec<Folder>, next: Next, window: &mut Window, cx: &mut Context<Self>) {
        self.edit(None, "", folders, next, window, cx);
    }

    pub fn edit_project(&mut self, project: &Project, window: &mut Window, cx: &mut Context<Self>) {
        self.edit(Some(project.id.clone()), &project.name, project.folders.clone(), Next::Back, window, cx);
    }

    fn edit(&mut self, id: Option<SharedString>, name: &str, folders: Vec<Folder>, next: Next, window: &mut Window, cx: &mut Context<Self>) {
        let input = cx.new(|cx| Input::new(word!("Name"), cx).short());
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&input, window, |this, _, _: &Submitted, _, cx| this.save_project(cx)).detach();
        input.update(cx, |input, cx| input.set_text(name, window, cx));
        input.focus_handle(cx).focus(window, cx);
        self.board.close_menu();
        let folders = folders.into_iter().map(|folder| Self::folder_row(folder, window, cx)).collect();
        let flags = FLAGS.each_ref().map(|flag| self.works.settings.chosen(id.as_ref()?, flag.name));
        self.projects.editor = Some(Editor { id, name: input, folders, flags, next, removing: false, error: None });
        self.screens.show(Screen::Editor);
        cx.notify();
    }

    fn folder_row(folder: Folder, window: &mut Window, cx: &mut Context<Self>) -> Row {
        let setup = cx.new(|cx| Input::new(say!("Setup command, such as pnpm install"), cx).line());
        setup.update(cx, |input, cx| input.set_text(&folder.setup, window, cx));
        cx.subscribe_in(&setup, window, |this, _, _: &Submitted, _, cx| this.save_project(cx)).detach();
        Row { folder, setup }
    }

    /// 만들거나 고치던 것을 버린다.
    pub fn close_editor(&mut self) {
        self.screens.leave(Screen::Editor);
        self.projects.editor = None;
    }

    pub fn leave_project(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.close_editor();
        if self.composing() {
            return self.compose_again(window, cx);
        }
        self.focus.focus(window, cx);
        cx.notify();
    }

    /// 이름을 쓰지 않았으면 첫 폴더의 이름을 쓴다.
    fn project_name(&self, editor: &Editor, cx: &Context<Self>) -> String {
        let written = editor.name.read(cx).text().trim().to_string();
        if written.is_empty() { editor.folders.first().map_or(String::new(), |row| row.folder.label.to_string()) } else { written }
    }

    fn save_project(&mut self, cx: &mut Context<Self>) {
        let Some(editor) = &self.projects.editor else { return };
        let name = self.project_name(editor, cx);
        let folders = editor.folders.iter().map(|row| Member { path: row.folder.path.clone(), setup: row.setup.read(cx).text().trim().to_string().into() }).collect();
        let command = Command::Project { id: editor.id.clone(), name, folders };
        let flags = editor.id.iter().flat_map(|id| FLAGS.iter().zip(editor.flags).map(|(flag, on)| (id.clone(), flag.name, on))).filter(|(id, name, on)| self.works.settings.chosen(id, name) != *on).collect::<Vec<_>>();
        // 폴더가 없으면 부를 이름이라도 있어야 한다.
        let empty = editor.folders.is_empty() && editor.name.read(cx).text().trim().is_empty();
        if let Some(editor) = &mut self.projects.editor {
            editor.error = empty.then_some(say!("Give it a name, or add a folder."));
        }
        if !empty {
            self.send(command);
            for (id, name, on) in flags {
                self.set(Some(id), name, on);
            }
        }
        cx.notify();
    }

    pub fn saved(&mut self, id: Option<SharedString>, window: &mut Window, cx: &mut Context<Self>) {
        // 옮긴 작업의 폴더를 더한 것처럼 이 화면 밖에서도 저장한다.
        if !self.screens.leave(Screen::Editor) {
            return;
        }
        let Some(editor) = self.projects.editor.take() else { return };
        match (id, editor.next) {
            (Some(id), Next::Compose) if self.composing() => {
                self.pick_project(id, cx);
                self.compose_again(window, cx);
            }
            (Some(id), Next::Compose) => self.compose_in(id, window, cx),
            (Some(id), Next::Open) => self.open_binder(id, None, window, cx),
            (Some(id), Next::Move(key)) => {
                self.send(board::wire::Command::Move { key, project: id });
                self.leave_project(window, cx);
            }
            _ => self.leave_project(window, cx),
        }
    }

    fn add_folder(&mut self, folder: Folder, window: &mut Window, cx: &mut Context<Self>) {
        let row = Self::folder_row(folder, window, cx);
        if let Some(editor) = &mut self.projects.editor {
            if editor.folders.iter().all(|one| one.folder.path != row.folder.path) {
                editor.folders.push(row);
            }
            editor.error = None;
        }
        cx.notify();
    }

    fn choose_folders(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let chosen = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: true, prompt: Some(say!("Add").into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = chosen.await else { return };
            this.update_in(cx, |this, window, cx| {
                for path in paths {
                    let label = path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned().into();
                    this.add_folder(Folder { path: path.to_string_lossy().into_owned().into(), label, apart: false, setup: "".into() }, window, cx);
                }
            })
            .ok();
        })
        .detach();
    }

    pub fn project_page(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let editor = self.projects.editor.as_ref()?;
        let label = |text: &'static str| div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).child(text);
        let muted = |text: SharedString| div().text_size(px(13.)).line_height(px(19.5)).text_color(theme.muted).child(text);
        let first = editor.folders.first().map(|row| row.folder.label.clone());
        let fresh: Vec<_> = works.folders.iter().filter(|folder| editor.folders.iter().all(|one| one.folder.path != folder.path)).take(6).collect();
        let several = editor.folders.len() > 1;
        // 준비 명령은 사본에서만 돌리므로, 사본을 만들 수 없는 폴더에는 적을 칸이 없다. 아직 저장하지 않은 폴더는 어느 쪽인지 모른다.
        let direct = |folder: &Folder| works.projects.iter().flat_map(|project| &project.folders).any(|one| one.path == folder.path && !one.apart);
        let folders = editor.folders.iter().enumerate().map(|(i, Row { folder, setup })| {
            let line = div()
                .flex()
                .items_center()
                .gap(px(10.))
                .h(px(44.))
                .pl(px(12.))
                .pr(px(8.))
                .child(icon(FOLDER, 16., 2., theme.muted))
                .child(div().flex_none().max_w(px(220.)).truncate().text_size(px(13.5)).font_weight(FontWeight::MEDIUM).child(folder.label.clone()))
                .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.faint).child(folder.path.clone()))
                .when(several && i == 0, |this| this.child(div().flex_none().text_size(px(12.)).text_color(theme.muted).child(say!("Work starts here"))))
                .child(plain(SharedString::from(format!("drop/{}", folder.path)), CLOSE, theme).tooltip(|_, cx| Hint::view(say!("Take this folder out"), cx)).on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(editor) = &mut this.projects.editor {
                        editor.folders.remove(i);
                    }
                    cx.notify();
                })));
            let setup = (!direct(folder)).then(|| {
                div()
                    .flex()
                    .gap(px(10.))
                    .pl(px(12.))
                    .pr(px(12.))
                    .pb(px(11.))
                    .font_family(MONO)
                    .text_size(px(12.))
                    .line_height(px(20.))
                    .child(div().flex_none().w(px(16.)).text_center().text_color(theme.faint).child("$"))
                    .child(div().flex_1().min_w_0().child(setup.clone()))
            });
            div().flex().flex_col().when(i > 0, |this| this.border_t_1().border_color(theme.line)).child(line).children(setup)
        });
        let add = button("add", theme).child(icon(PLUS, 15., 2.2, theme.ink)).child(say!("Add folder")).on_click(cx.listener(|this, _, window, cx| this.choose_folders(window, cx)));
        let suggested = (!fresh.is_empty()).then(|| {
            div().flex().flex_col().gap(px(8.)).child(muted(say!("Used recently").into())).child(div().flex().flex_wrap().gap(px(6.)).children(fresh.into_iter().map(|folder| {
                let pick = folder.clone();
                button(SharedString::from(format!("recent/{}", folder.path)), theme)
                    .max_w(px(300.))
                    .child(icon(PLUS, 13., 2.2, theme.muted))
                    .child(div().min_w_0().truncate().child(folder.label.clone()))
                    .on_click(cx.listener(move |this, _, window, cx| this.add_folder(pick.clone(), window, cx)))
            })))
        });
        // 새 프로젝트는 기본값을 따르며 시작한다.
        let flags = editor.id.is_some().then(|| {
            let rows = FLAGS.iter().enumerate().map(|(i, Flag { name, text, note, now })| {
                let follow = if now(works.settings.of(None)) { say!("Default (on)") } else { say!("Default (off)") };
                let choices = [(None, follow), (Some(true), say!("On")), (Some(false), say!("Off"))].into_iter().enumerate().map(|(n, (value, label))| {
                    let here = editor.flags[i] == value;
                    div()
                        .id((*name, n))
                        .flex()
                        .items_center()
                        .h(px(26.))
                        .px(px(9.))
                        .rounded(px(7.))
                        .text_size(px(12.5))
                        .whitespace_nowrap()
                        .cursor_pointer()
                        .map(|this| if here { this.bg(theme.panel).shadow_sm().font_weight(FontWeight::MEDIUM) } else { this.text_color(theme.muted) })
                        .child(label)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if let Some(editor) = &mut this.projects.editor {
                                editor.flags[i] = value;
                            }
                            cx.notify();
                        }))
                }).collect::<Vec<_>>();
                div()
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .pl(px(12.))
                    .pr(px(8.))
                    .py(px(8.))
                    .when(i > 0, |this| this.border_t_1().border_color(theme.line))
                    .child(div().flex_1().min_w_0().text_size(px(13.)).line_height(px(19.5)).child(words::say(text)).children(note.map(|note| div().text_size(px(12.5)).text_color(theme.muted).child(words::say(note)))))
                    .child(div().flex().flex_none().p(px(2.)).rounded(px(9.)).bg(theme.tint(0.05, theme.panel)).children(choices))
            }).collect::<Vec<_>>();
            div().flex().flex_col().gap(px(8.)).child(label(say!("New work"))).child(div().rounded(px(10.)).border_1().border_color(theme.line_strong).bg(theme.panel).children(rows))
        });
        let back = button("back", theme).child(say!("Cancel")).on_click(cx.listener(|this, _, window, cx| this.leave_project(window, cx)));
        let save = primary("save", !editor.folders.is_empty() || !editor.name.read(cx).text().trim().is_empty(), theme)
            .child(match (&editor.id, &editor.next) {
                (Some(_), _) => say!("Save"),
                (None, Next::Move(_)) => say!("Create and move"),
                _ => say!("Create project"),
            })
            .on_click(cx.listener(|this, _, _, cx| this.save_project(cx)));
        let remove = editor.id.clone().map(|id| {
            let ask = |removing: bool| {
                cx.listener(move |this: &mut Self, _, _, cx| {
                    if let Some(editor) = &mut this.projects.editor {
                        editor.removing = removing;
                    }
                    cx.notify();
                })
            };
            if !editor.removing {
                return button("remove", theme).child(say!("Remove project")).on_click(ask(true)).into_any_element();
            }
            div()
                .flex()
                .items_center()
                .gap(px(8.))
                .child(button("really", theme).border_color(theme.fail).text_color(theme.fail).child(say!("Remove")).on_click(cx.listener(move |this, _, window, cx| {
                    this.send(Command::Remove { id: id.clone() });
                    this.leave_project(window, cx);
                })))
                .child(button("keep", theme).child(say!("Keep")).on_click(ask(false)))
                .into_any_element()
        });
        // 프로젝트의 폴더에 둔 스킬은 지우지 않지만 더는 찾을 길이 없다.
        let skills = works.shelf.skills.iter().filter(|skill| skill.own && editor.id.as_ref().is_some_and(|id| skill.at.contains(id))).count();
        let leaving = match skills {
            0 => say!("Only the project goes away. Its folders and work stay.").to_string(),
            1 => say!("The project goes away, and agents can no longer use its skill. Its folders and work stay.").to_string(),
            many => say!("The project goes away, and agents can no longer use its {n} skills. Its folders and work stay.", n = many),
        };
        let page = div().id("project").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().items_center().px(px(32.)).child(
            div()
                .flex()
                .flex_col()
                .w_full()
                .max_w(px(620.))
                // 폴더를 더해도 위쪽이 움직이지 않게 가운데에 두지 않는다.
                .pt(px(120.))
                .pb(px(32.))
                .gap(px(20.))
                .child(div().text_size(px(24.)).line_height(px(34.)).font_weight(FontWeight::SEMIBOLD).child(if editor.id.is_some() { say!("Project settings") } else { say!("New project") }))
                .child(div().flex().flex_col().gap(px(8.)).child(label(say!("Name"))).child(editor.name.clone()).children(
                    first.filter(|_| editor.name.read(cx).text().trim().is_empty()).map(|first| muted(say!("Leave it empty to call it {name}.", name = first).into())),
                ))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(8.))
                        .child(label(say!("Repositories and folders")))
                        .child(muted(say!("One request can work in all of them, and you can leave this empty for research or writing. A setup command runs in each new worktree of its folder, before the agent starts.").into()))
                        .when(!editor.folders.is_empty(), |this| this.child(div().rounded(px(10.)).border_1().border_color(theme.line_strong).bg(theme.panel).children(folders)))
                        .child(div().flex().child(add)),
                )
                .children(suggested)
                .children(flags)
                .children(editor.error.map(|error| div().text_size(px(13.)).text_color(theme.fail).child(error)))
                .when(editor.removing, |this| this.child(muted(leaving.into())))
                .child(div().flex().items_center().gap(px(8.)).children(remove).child(div().flex_1()).child(back).child(save)),
        );
        Some(page.into_any_element())
    }
}
