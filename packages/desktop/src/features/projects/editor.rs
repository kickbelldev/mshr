//! 프로젝트 설정 화면: 이름과, 함께 다룰 저장소나 폴더, 폴더마다의 준비 명령, 이 프로젝트의 설정. 폴더에는 아무것도 적지 않는다.

use gpui::{AnyElement, Context, Entity, Focusable, FontWeight, PathPromptOptions, SharedString, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        projects::called,
        projects::wire::{Command, Folder, Member, Project, Tool},
        settings::{FLAGS, Flag},
    },
    lib::{
        input::{Input, Submitted},
        parts::{CLOSE, FOLDER, PLUG, PLUS, Hint, button, icon, plain, primary},
        theme::{MONO, Theme},
        words,
    },
    screen::Screen,
    wire::Works,
};

struct Row {
    folder: Folder,
    setup: Entity<Input>,
}

pub struct Editor {
    id: SharedString,
    name: Entity<Input>,
    folders: Vec<Row>,
    /// FLAGS의 차례로, 이 프로젝트에서 따로 고른 것. None이면 기본값을 따른다.
    flags: [Option<bool>; FLAGS.len()],
    /// 묻지 않고 쓰는 도구 가운데 남길 것과, 뺀 것.
    tools: Vec<Tool>,
    revoked: Vec<SharedString>,
    /// 지울지 한 번 더 묻는다.
    removing: bool,
    error: Option<&'static str>,
}

impl Desk {
    pub fn edit_project(&mut self, project: &Project, window: &mut Window, cx: &mut Context<Self>) {
        let name = cx.new(|cx| Input::new(word!("Name"), cx).short());
        cx.observe(&name, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&name, window, |this, _, _: &Submitted, _, cx| this.save_project(cx)).detach();
        name.update(cx, |input, cx| input.set_text(&project.name, window, cx));
        name.focus_handle(cx).focus(window, cx);
        self.board.close_menu();
        let id = project.id.clone();
        let folders = project.folders.iter().map(|folder| Self::folder_row(folder.clone(), window, cx)).collect();
        let flags = FLAGS.each_ref().map(|flag| self.works.settings.chosen(&id, flag.name));
        self.projects.editor = Some(Editor { id, name, folders, flags, tools: project.tools.clone(), revoked: vec![], removing: false, error: None });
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
        self.projects.maker = None;
    }

    pub fn leave_project(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.close_editor();
        if self.composing() {
            return self.compose_again(window, cx);
        }
        self.focus.focus(window, cx);
        cx.notify();
    }

    fn save_project(&mut self, cx: &mut Context<Self>) {
        let Some(editor) = &self.projects.editor else { return };
        let name = called(editor.name.read(cx).text(), editor.folders.first().map(|row| &row.folder.label));
        // 폴더가 없으면 부를 이름이라도 있어야 한다.
        let empty = name.is_empty();
        let folders = editor.folders.iter().map(|row| Member { path: row.folder.path.clone(), setup: row.setup.read(cx).text().trim().to_string().into() }).collect();
        let command = Command::Project { id: Some(editor.id.clone()), name, folders };
        let flags = FLAGS.iter().zip(editor.flags).map(|(flag, on)| (editor.id.clone(), flag.name, on)).filter(|(id, name, on)| self.works.settings.chosen(id, name) != *on).collect::<Vec<_>>();
        let revoke = (!editor.revoked.is_empty()).then(|| Command::Revoke { id: editor.id.clone(), tools: editor.revoked.clone() });
        if let Some(editor) = &mut self.projects.editor {
            editor.error = empty.then_some(say!("Give it a name, or add a folder."));
        }
        if !empty {
            self.send(command);
            if let Some(revoke) = revoke {
                self.send(revoke);
            }
            for (id, name, on) in flags {
                self.set(Some(id), name, on);
            }
        }
        cx.notify();
    }

    pub fn saved(&mut self, id: Option<SharedString>, window: &mut Window, cx: &mut Context<Self>) {
        // 옮긴 작업의 폴더를 더한 것처럼 이 화면 밖에서도 저장한다.
        if !self.project_made(id.as_ref(), window, cx) && self.screens.holds(Screen::Editor) {
            self.leave_project(window, cx);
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

    /// 고른 폴더를 하나씩 add에 넘긴다.
    pub(super) fn choose_folders(&mut self, add: fn(&mut Self, Folder, &mut Window, &mut Context<Self>), window: &mut Window, cx: &mut Context<Self>) {
        let chosen = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: true, prompt: Some(say!("Add").into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = chosen.await else { return };
            this.update_in(cx, |this, window, cx| {
                for path in paths {
                    let label = path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned().into();
                    add(this, Folder { path: path.to_string_lossy().into_owned().into(), label, apart: false, setup: "".into() }, window, cx);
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
        let direct = |folder: &Folder| works.known && works.projects.iter().flat_map(|project| &project.folders).any(|one| one.path == folder.path && !one.apart);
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
        let add = button("add", theme).child(icon(PLUS, 15., 2.2, theme.ink)).child(say!("Add folder")).on_click(cx.listener(|this, _, window, cx| this.choose_folders(Self::add_folder, window, cx)));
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
        let flags = {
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
        };
        let tools = (!editor.tools.is_empty()).then(|| {
            let rows = editor.tools.iter().enumerate().map(|(i, tool)| {
                div()
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .h(px(44.))
                    .pl(px(12.))
                    .pr(px(8.))
                    .when(i > 0, |this| this.border_t_1().border_color(theme.line))
                    .child(icon(PLUG, 16., 1.9, theme.muted))
                    .child(div().flex_none().max_w(px(220.)).truncate().text_size(px(13.5)).font_weight(FontWeight::MEDIUM).child(tool.service.clone()))
                    .child(div().flex_1().min_w_0().truncate().font_family(MONO).text_size(px(12.)).text_color(theme.muted).child(tool.name.clone()))
                    .child(plain(SharedString::from(format!("revoke/{}", tool.id)), CLOSE, theme).tooltip(|_, cx| Hint::view(say!("Ask me again"), cx)).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(editor) = &mut this.projects.editor {
                            let tool = editor.tools.remove(i);
                            editor.revoked.push(tool.id);
                        }
                        cx.notify();
                    })))
            }).collect::<Vec<_>>();
            div()
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(label(say!("Tools it may always use")))
                .child(muted(say!("Work in this project uses these connected tools without asking. Take one out to be asked again.").into()))
                .child(div().rounded(px(10.)).border_1().border_color(theme.line_strong).bg(theme.panel).children(rows))
        });
        let back = button("back", theme).child(say!("Cancel")).on_click(cx.listener(|this, _, window, cx| this.leave_project(window, cx)));
        let save = primary("save", !editor.folders.is_empty() || !editor.name.read(cx).text().trim().is_empty(), theme)
            .child(say!("Save"))
            .on_click(cx.listener(|this, _, _, cx| this.save_project(cx)));
        let remove = {
            let id = editor.id.clone();
            let ask = |removing: bool| {
                cx.listener(move |this: &mut Self, _, _, cx| {
                    if let Some(editor) = &mut this.projects.editor {
                        editor.removing = removing;
                    }
                    cx.notify();
                })
            };
            if editor.removing {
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
            } else {
                button("remove", theme).child(say!("Remove project")).on_click(ask(true)).into_any_element()
            }
        };
        // 프로젝트의 폴더에 둔 스킬은 지우지 않지만 더는 찾을 길이 없다.
        let skills = works.shelf.skills.iter().filter(|skill| skill.own && skill.at.contains(&editor.id)).count();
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
                .child(div().text_size(px(24.)).line_height(px(34.)).font_weight(FontWeight::SEMIBOLD).child(say!("Project settings")))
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
                .child(flags)
                .children(tools)
                .children(editor.error.map(|error| div().text_size(px(13.)).text_color(theme.fail).child(error)))
                .when(editor.removing, |this| this.child(muted(leaving.into())))
                .child(div().flex().items_center().gap(px(8.)).child(remove).child(div().flex_1()).child(back).child(save)),
        );
        Some(page.into_any_element())
    }
}
