//! 바뀐 코드의 그림. 모든 파일을 한 스크롤에 이어 놓고, 파일마다 왼쪽에 전, 오른쪽에 후를 나란히 놓아 바뀐 곳끼리 띠로 잇는다.
//! 한 줄로 늘어놓아 볼 수도 있다.
//!
//! 바뀐 곳은 양쪽의 줄 수가 다르다. 빈 줄로 맞추지 않고, 화면의 한 높이(beam)에서 늘 같은 곳이 마주 보게 파일 칸 안에서 양쪽을 따로 내린다.
//! 칸의 높이는 바뀐 곳마다 긴 쪽을 더한 만큼이라, 짧은 쪽은 칸의 위에 붙어 들어와 아래에 붙어 나가고 옆 파일을 침범하지 않는다.
//! 파일의 첫 줄이 보이는 동안에는 두 쪽의 첫 줄을 나란히 둔다. 짧은 쪽이 머리에서 떨어져 내려오지 않는다.

use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    ops::Range,
    rc::Rc,
    sync::Arc,
};

use gpui::{
    AnyElement, App, Bounds, Context, CursorStyle, Div, FontWeight, Hitbox, HitboxBehavior, Hsla, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PathBuilder, Pixels, Rgba, SharedString,
    Stateful, TextAlign, TextRun, Window, canvas, div, fill, font, point, prelude::*, px, relative, size,
};

use crate::{
    app::Desk,
    features::results::{code::PANEL, notes::{ROOM, Note, text_of}, wire::{Changed, Changes, Part, Piece, Sheet}},
    lib::{
        files::{color_of, counts},
        parts::{self, CHEVRON, FOLDER, NEXT, Hint, icon, plain},
        pick::{pull, word_at},
        theme::{MONO, Theme},
        wire::{How, Kind, PartKind},
    },
    reader::Seen,
};

const ROW: f32 = 21.;
const TEXT: f32 = 12.;
/// 줄 번호 칸, 두 쪽 사이의 띠, 오른쪽 끝의 눈금
const NUMBERS: f32 = 46.;
const RIBBON: f32 = 32.;
const MARKS: f32 = 10.;
const PAD: f32 = 12.;
/// 줄 수로 잰 높이: 파일의 머리, 줄 대신 적는 말, 접어 둔 줄, 파일 끝의 여백
const HEAD: f32 = 2.;
const NOTE: f32 = 2.;
const FOLD: f32 = 1.4;
const TAIL: f32 = 0.8;
/// 양쪽이 마주 보는 높이. 위에서부터 화면의 이만큼.
const BEAM: f32 = 1. / 3.;

/// 한 덩어리가 놓이는 자리. 단위는 줄이고 파일 칸의 위에서 잰다. 두 개짜리는 [전, 후].
#[derive(Clone, Debug, PartialEq)]
struct Place {
    kind: PartKind,
    /// 스크롤이 지나는 자리와 길이
    at: f32,
    tall: f32,
    /// 각 쪽에서의 자리와 높이
    top: [f32; 2],
    high: [f32; 2],
    /// 그 쪽 글의 몇 번째 줄부터 몇 줄인가
    first: [usize; 2],
    rows: [usize; 2],
    /// 줄에 단 말의 자리: 몇 줄 뒤에 얼마나 띄우나
    gaps: [Vec<(usize, f32)>; 2],
}

impl Place {
    /// 이 쪽의 줄이 덩어리의 위에서 떨어진 만큼
    fn row(&self, side: usize, row: usize) -> f32 {
        row as f32 + self.gaps[side].iter().filter(|(after, _)| *after <= row).map(|(_, high)| high).sum::<f32>()
    }

    fn changes(&self) -> bool {
        !matches!(self.kind, PartKind::Same | PartKind::Fold)
    }
}

/// opened: 펼친 덩어리가 시작하는 전의 줄. 일을 맡긴 때의 글은 바뀌지 않아, 보는 동안 코드가 더 바뀌어도 펼친 곳이 남는다.
/// notes: 말을 단 줄(쪽, 줄)과 그 아래에 띄울 높이.
fn places(parts: &[Part], opened: Option<&HashSet<usize>>, split: bool, notes: &[(usize, usize, f32)]) -> Vec<Place> {
    let mut at = 0.;
    let mut top = [0.; 2];
    parts
        .iter()
        .map(|part| {
            let first = [part.old.0, part.now.0];
            let rows = [part.old.1, part.now.1];
            let mut gaps = [0, 1].map(|side| notes.iter().filter(|(on, line, _)| *on == side && (first[side]..first[side] + rows[side]).contains(line)).map(|(_, line, high)| (line - first[side] + 1, *high)).collect::<Vec<_>>());
            let noted = gaps.iter().any(|gaps| !gaps.is_empty());
            let kind = if part.kind == PartKind::Fold && (noted || opened.is_some_and(|opened| opened.contains(&part.old.0))) { PartKind::Same } else { part.kind };
            if kind == PartKind::Same {
                // 그대로인 줄은 띄운 뒤에도 나란해야 한다.
                gaps = [gaps.concat(), gaps.concat()];
            }
            let high = [0, 1].map(|side| if kind == PartKind::Fold { FOLD } else { rows[side] as f32 + gaps[side].iter().map(|(_, high)| high).sum::<f32>() });
            let place = if split {
                Place { kind, at, tall: high[0].max(high[1]), top, high, first, rows, gaps }
            } else {
                // 한 줄로 늘어놓으면 뺀 줄 아래에 더한 줄이 온다. 그대로인 줄은 한 번만 놓는다.
                let old = if matches!(kind, PartKind::Same | PartKind::Fold) { 0. } else { high[0] };
                Place { kind, at, tall: old + high[1], top: [at, at + old], high, first, rows, gaps }
            };
            at += place.tall;
            top = [top[0] + high[0], top[1] + high[1]];
            place
        })
        .collect()
}

fn length(places: &[Place]) -> f32 {
    places.last().map_or(0., |place| place.at + place.tall)
}

/// 칸의 이 높이에서 같은 곳이 마주 보게 하려면 각 쪽을 얼마나 내려야 하나. hidden: 칸에서 화면 위로 넘어간 만큼. 그보다 더 내리면 위가 빈다.
fn drift(places: &[Place], beam: f32, hidden: f32) -> [f32; 2] {
    let beam = beam.clamp(0., length(places));
    let on = places.iter().rfind(|place| place.at <= beam);
    [0, 1].map(|side| on.map_or(0., |place| (beam - place.top[side] - (beam - place.at).min(place.high[side])).min(hidden.max(0.))))
}

/// 화면의 어느 높이에서 마주 보게 할까. 처음에는 맨 위, 끝에서는 맨 아래여서 문서의 처음과 끝이 가지런하다. span: 스크롤할 수 있는 길이.
fn beam(scrolled: f32, span: f32, tall: f32) -> f32 {
    if span <= 0. {
        return 0.;
    }
    let near = (span / tall).min(1.);
    let (rise, fall) = (tall * BEAM * near, tall * (1. - BEAM) * near);
    let left = span - scrolled;
    if scrolled < rise {
        tall * BEAM * scrolled / rise
    } else if left < fall {
        tall - tall * (1. - BEAM) * left / fall
    } else {
        tall * BEAM
    }
}

/// 한 줄의 폭. 옆으로 밀 수 있는 폭을 정하는 데 쓴다.
fn cells(line: &Vec<Piece>) -> usize {
    line.iter().map(|piece| parts::cells(&piece.text)).sum()
}

/// 파일 하나가 스크롤에서 차지하는 칸.
struct Leaf {
    path: SharedString,
    at: f32,
    tall: f32,
    /// 머리의 높이. 파일 하나만 보면 머리가 그림 밖에 있다.
    head: f32,
    shut: bool,
    split: bool,
    /// 줄 대신, 또는 줄 위에 적는 말
    note: Option<SharedString>,
    sheet: Option<Arc<Sheet>>,
    places: Vec<Place>,
}

impl Leaf {
    /// 줄이 시작하는 자리
    fn body(&self) -> f32 {
        self.at + self.head + if self.note.is_some() { NOTE } else { 0. }
    }

    fn end(&self) -> f32 {
        self.at + self.tall
    }

    fn changes(&self) -> impl Iterator<Item = &Place> {
        self.places.iter().filter(|place| place.changes())
    }

    /// 이 덩어리의 이쪽 줄이 따로 보이는가. 한 줄로 늘어놓으면 그대로인 줄은 후의 것만 보인다.
    fn shows(&self, place: &Place, side: usize) -> bool {
        self.split || side == 1 || place.changes()
    }

    /// 보이는 순서. 한 줄로 늘어놓으면 뺀 줄 다음에 더한 줄이 온다.
    fn rank(&self, dot: Dot) -> Option<Rank> {
        let holds = |place: &Place| self.shows(place, dot.side) && (place.first[dot.side]..place.first[dot.side] + place.rows[dot.side]).contains(&dot.line);
        Some((self.places.iter().position(holds)?, dot.side, dot.line))
    }

    /// 고른 곳의 처음과 끝.
    fn ends(&self, pick: &Pick) -> Option<[(Rank, usize); 2]> {
        if pick.path != self.path || pick.anchor == pick.head {
            return None;
        }
        let [a, b] = [pick.anchor, pick.head].map(|dot| Some((self.rank(dot)?, dot.at)));
        let (a, b) = (a?, b?);
        Some([a.min(b), a.max(b)])
    }

    /// 고른 곳에 든 이 줄의 글자. 나란히 놓았으면 고른 쪽에만 있다.
    fn cut(&self, [from, to]: [(Rank, usize); 2], rank: Rank, length: usize) -> Option<Range<usize>> {
        if rank < from.0 || rank > to.0 || self.split && rank.1 != from.0.1 {
            return None;
        }
        let start = if rank == from.0 { from.1 } else { 0 };
        let end = if rank == to.0 { to.1 } else { length };
        Some(start.min(length)..end.min(length))
    }

    /// 고른 코드. 접혀 있는 줄도 사이에 있으면 든다.
    fn picked(&self, pick: &Pick) -> Option<String> {
        let (sheet, ends) = (self.sheet.as_ref()?, self.ends(pick)?);
        let mut lines = vec![];
        for (nth, place) in self.places.iter().enumerate() {
            for side in [0, 1].into_iter().filter(|side| self.shows(place, *side)) {
                for line in place.first[side]..place.first[side] + place.rows[side] {
                    let text = text_of(sheet, side, line)?;
                    if let Some(range) = self.cut(ends, (nth, side, line), text.len()) {
                        lines.push(text.get(range)?.to_string());
                    }
                }
            }
        }
        Some(lines.join("\n"))
    }
}

/// 코드의 한 자리: 전(0)과 후(1) 가운데 어느 쪽의, 몇 번째 줄의, 몇 번째 글자 앞인가.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Dot {
    side: usize,
    line: usize,
    at: usize,
}

/// 몇 번째 덩어리의, 어느 쪽의, 몇 번째 줄인가
type Rank = (usize, usize, usize);

/// 고른 코드. 한 파일 안에서, 나란히 놓았으면 한쪽에서만 고른다.
struct Pick {
    path: SharedString,
    anchor: Dot,
    head: Dot,
    dragging: bool,
}

/// 누른 것을 화면의 정한 높이에 붙들어 둔다. 직접 스크롤할 때까지는 위에서 코드가 더 오거나 접은 줄이 펼쳐져도 움직이지 않는다.
#[derive(Clone, PartialEq)]
struct Aim {
    path: SharedString,
    what: What,
}

/// 숫자는 화면의 위에서 떨어진 줄 수. 바뀐 곳은 늘 마주 보는 높이에 온다.
#[derive(Clone, Copy, PartialEq)]
enum What {
    Head(f32),
    /// 이 줄(전)에서 시작하는 덩어리
    Line(usize, f32),
    /// 그 파일의 몇 번째 바뀐 곳
    Change(usize),
}

impl Aim {
    /// 붙들어 둔 것이 놓인 자리
    fn place(&self, leaves: &[Leaf]) -> Option<f32> {
        let leaf = leaves.iter().find(|leaf| leaf.path == self.path)?;
        Some(match self.what {
            What::Head(_) => leaf.at,
            What::Line(line, _) => leaf.body() + leaf.places.iter().find(|place| place.first[0] == line)?.at,
            What::Change(nth) => leaf.body() + leaf.changes().nth(nth)?.at,
        })
    }

    /// 스크롤이 어디여야 하나.
    fn at(&self, leaves: &[Leaf], tall: f32) -> Option<f32> {
        let from = match self.what {
            What::Head(from) | What::Line(_, from) => from,
            What::Change(_) => tall * BEAM,
        };
        Some(self.place(leaves)? - from)
    }
}

/// 마지막으로 그렸을 때 양쪽이 마주 보던 곳: 어느 파일의 어느 덩어리이고, 그것이 스크롤의 어디에 있었나.
/// 위쪽에서 줄이 늘거나 줄어도 이곳은 화면에서 움직이지 않게 한다.
#[derive(Default)]
struct Anchor {
    path: SharedString,
    place: Option<(PartKind, usize)>,
    at: f32,
}

impl Anchor {
    fn of(leaves: &[Leaf], beam: f32) -> Self {
        let Some(leaf) = leaves.iter().rfind(|leaf| leaf.at <= beam) else { return Self::default() };
        let place = leaf.places.iter().rfind(|place| leaf.body() + place.at <= beam);
        Self { path: leaf.path.clone(), place: place.map(|place| (place.kind, place.first[0])), at: place.map_or(leaf.at, |place| leaf.body() + place.at) }
    }

    /// 새로 놓은 자리에서 얼마나 옮겨 갔나.
    fn moved(&self, leaves: &[Leaf]) -> f32 {
        let Some(leaf) = leaves.iter().find(|leaf| leaf.path == self.path) else { return 0. };
        let at = self.place.and_then(|(kind, line)| {
            let same = leaf.places.iter().find(|place| place.kind == kind && place.first[0] == line).map(|place| place.at);
            let near = || leaf.places.iter().rfind(|place| place.first[0] <= line).map(|place| place.at + ((line - place.first[0]) as f32).min(place.tall));
            same.or_else(near)
        });
        at.map_or(leaf.at, |at| leaf.body() + at) - self.at
    }
}

/// 바뀐 코드에서 보고 있는 곳.
pub struct Look {
    /// 나란히 보기를 골랐는가
    pub split: bool,
    /// 나란히 놓을 만큼 넓은가
    pub wide: bool,
    scroll: gpui::ScrollHandle,
    /// 파일마다의 코드와 가장 긴 줄의 칸 수
    sheets: HashMap<SharedString, (Arc<Sheet>, usize)>,
    /// 파일마다 펼친 덩어리
    opened: HashMap<SharedString, HashSet<usize>>,
    /// 사용자가 접거나 펼친 파일
    shut: HashMap<SharedString, bool>,
    /// 이 태스크가 고친 파일만 본다.
    pub only: Option<SharedString>,
    /// 볼 태스크를 고르는 목록을 펼쳤는가
    pub choosing: bool,
    /// 코드 대신 보고 있는 결과
    pub seen: Seen,
    /// 사용자가 골랐는가. 고르기 전에는 가장 볼 만한 것을 따라간다.
    pub chosen: bool,
    /// 중간 자료를 펼쳤는가
    pub steps: bool,
    /// 다 된 모습 대신 바뀐 곳을 본다.
    pub parts: bool,
    /// 그림을 나란히 두지 않고 하나만 크게 본다.
    pub single: bool,
    aim: Option<Aim>,
    anchor: RefCell<Anchor>,
    beam: Cell<f32>,
    pick: RefCell<Option<Pick>>,
    /// 지난번에 그린 그림의 자리
    hovered: Rc<RefCell<Option<Hitbox>>>,
    /// 보고 있는 일과, 일마다 달아 둔 말
    pub work: SharedString,
    pub notes: Vec<Note>,
}

impl Default for Look {
    fn default() -> Self {
        Self {
            split: true,
            wide: true,
            scroll: gpui::ScrollHandle::new(),
            sheets: HashMap::new(),
            opened: HashMap::new(),
            shut: HashMap::new(),
            only: None,
            choosing: false,
            seen: Seen::default(),
            chosen: false,
            steps: false,
            parts: false,
            single: false,
            aim: None,
            anchor: RefCell::default(),
            beam: Cell::default(),
            pick: RefCell::default(),
            hovered: Rc::default(),
            work: SharedString::default(),
            notes: vec![],
        }
    }
}

impl Look {
    /// 다른 일의 코드를 처음부터 본다.
    pub fn reset(&mut self) {
        let Self { split, wide, work, notes, .. } = std::mem::take(self);
        *self = Self { split, wide, work, notes, ..Self::default() };
    }

    pub fn put(&mut self, sheet: Arc<Sheet>) {
        let longest = sheet.old.iter().chain(&sheet.now).map(cells).max().unwrap_or(0);
        for note in self.notes.iter_mut().filter(|note| note.work == self.work && note.path == sheet.path) {
            note.follow(&sheet);
        }
        // 고른 줄이 옮겨 갔으면 엉뚱한 것을 고른 채로 두지 않는다.
        let same = |pick: &Pick| self.sheet(&sheet.path).is_some_and(|was| [pick.anchor, pick.head].iter().all(|dot| text_of(was, dot.side, dot.line) == text_of(&sheet, dot.side, dot.line)));
        let stale = self.pick.borrow().as_ref().is_some_and(|pick| pick.path == sheet.path && !same(pick));
        if stale {
            self.unpick();
        }
        self.sheets.insert(sheet.path.clone(), (sheet, longest));
    }

    /// 고른 코드.
    pub fn picked(&self, changes: &Changes) -> Option<String> {
        let pick = self.pick.borrow();
        let pick = pick.as_ref()?;
        self.leaves(changes).iter().find(|leaf| leaf.path == pick.path)?.picked(pick)
    }

    pub fn unpick(&self) {
        self.pick.replace(None);
    }

    /// 누른 자리부터 고르기 시작한다. 두 번 누르면 낱말을, 세 번 누르면 줄을 고른다.
    fn grab(&self, path: &SharedString, dot: Dot, event: &MouseDownEvent) {
        let mut pick = self.pick.borrow_mut();
        if let Some(pick) = pick.as_mut().filter(|pick| event.modifiers.shift && pick.path == *path) {
            pick.head = dot;
            pick.dragging = true;
            return;
        }
        let text = self.sheet(path).and_then(|sheet| text_of(sheet, dot.side, dot.line)).unwrap_or_default();
        let range = match event.click_count {
            0 | 1 => dot.at..dot.at,
            2 => word_at(&text, dot.at),
            _ => 0..text.len(),
        };
        *pick = Some(Pick { path: path.clone(), anchor: Dot { at: range.start, ..dot }, head: Dot { at: range.end, ..dot }, dragging: event.click_count < 2 });
    }

    pub fn sheet(&self, path: &SharedString) -> Option<&Sheet> {
        self.sheets.get(path).map(|(sheet, _)| sheet.as_ref())
    }

    fn notes_on<'a>(&'a self, path: &'a SharedString) -> impl Iterator<Item = &'a Note> {
        self.notes.iter().filter(move |note| note.work == self.work && note.path == *path)
    }

    /// 볼 코드. 태스크를 골랐으면 그 태스크가 고친 것만.
    pub fn code<'a>(&'a self, changes: &'a Changes) -> impl Iterator<Item = &'a Changed> {
        changes.files.iter().filter(|file| file.kind == Kind::Code && self.only.as_ref().is_none_or(|only| file.by.contains(only)))
    }

    /// 전과 후를 늘어놓을 파일. 글이나 표를 보고 있으면 그것 하나다.
    fn files<'a>(&'a self, changes: &'a Changes) -> impl Iterator<Item = &'a Changed> {
        let seen = self.seen.path.as_ref();
        self.code(changes).filter(move |_| seen.is_none()).chain(changes.files.iter().filter(move |file| Some(&file.path) == seen))
    }

    /// 고른 태스크 말고 이 파일을 함께 고친 태스크. 이 파일에 보이는 것은 그 태스크가 고친 것까지다.
    fn others(&self, changes: &Changes, file: &Changed) -> Option<SharedString> {
        let only = self.only.as_ref()?;
        let others = changes.tasks.iter().filter(|task| task.id != *only && file.by.contains(&task.id)).map(|task| task.title.as_ref()).collect::<Vec<_>>();
        (!others.is_empty()).then(|| say!("also changed by {names}", names = others.join(", ")).into())
    }

    /// 한 태스크가 고친 파일만 본다. None이면 모두 보고, 보던 파일에 그대로 있는다.
    pub fn choose(&mut self, changes: &Changes, only: Option<SharedString>) {
        self.only = only.filter(|only| changes.tasks.iter().any(|task| task.id == *only));
        self.choosing = false;
        let first = self.only.as_ref().and_then(|_| self.code(changes).next()).map(|file| file.path.clone());
        self.aim = None;
        if let Some(first) = first {
            self.go(&first);
        }
    }

    /// 이제 바뀌지 않은 파일의 코드를 버린다.
    pub fn keep(&mut self, changes: &Changes) {
        self.only = self.only.take().filter(|only| changes.tasks.iter().any(|task| task.id == *only));
        let paths = changes.files.iter().map(|file| &file.path).collect::<HashSet<_>>();
        self.sheets.retain(|path, _| paths.contains(path));
    }

    /// 지운 파일과 아주 많이 바뀐 파일은 접어 둔다.
    pub fn shut(&self, file: &Changed) -> bool {
        self.shut.get(&file.path).copied().unwrap_or(file.large || file.how == How::Deleted)
    }

    /// 접거나 펼친다. 누른 머리는 제자리에 있고, 화면 위에 붙어 있던 것은 접은 뒤에도 거기 있다.
    pub fn toggle(&mut self, changes: &Changes, file: &Changed) {
        let at = self.leaves(changes).iter().find(|leaf| leaf.path == file.path).map_or(0., |leaf| leaf.at);
        self.aim = Some(Aim { path: file.path.clone(), what: What::Head((at - self.scrolled()).max(0.)) });
        self.shut.insert(file.path.clone(), !self.shut(file));
    }

    /// 다른 것을 처음부터 본다.
    pub fn top(&mut self) {
        self.aim = None;
        self.anchor.take();
        self.scroll.set_offset(point(px(0.), px(0.)));
        self.unpick();
    }

    pub fn go(&mut self, path: &SharedString) {
        self.aim = Some(Aim { path: path.clone(), what: What::Head(0.) });
    }

    /// 접어 둔 줄을 그 자리에서 펼친다.
    fn unfold(&mut self, changes: &Changes, path: &SharedString, line: usize) {
        let leaves = self.leaves(changes);
        let Some(leaf) = leaves.iter().find(|leaf| leaf.path == *path) else { return };
        let Some(place) = leaf.places.iter().find(|place| place.first[0] == line) else { return };
        self.aim = Some(Aim { path: path.clone(), what: What::Line(line, leaf.body() + place.at - self.scrolled()) });
        self.opened.entry(path.clone()).or_default().insert(line);
    }

    /// 글을 이어서 볼 때(page.rs) 접어 둔 줄을 펼친다.
    pub fn open(&mut self, path: &SharedString, line: usize) {
        self.opened.entry(path.clone()).or_default().insert(line);
    }

    pub fn opened(&self, path: &SharedString, line: usize) -> bool {
        self.opened.get(path).is_some_and(|lines| lines.contains(&line))
    }

    /// 지금 보고 있는 파일
    pub fn here(&self) -> SharedString {
        self.aim.as_ref().map_or_else(|| self.anchor.borrow().path.clone(), |aim| aim.path.clone())
    }

    fn scrolled(&self) -> f32 {
        -f32::from(self.scroll.offset().y) / ROW
    }

    fn leaves(&self, changes: &Changes) -> Vec<Leaf> {
        let mut at = 0.;
        self.files(changes)
            .map(|file| {
                let alone = self.seen.path.is_some();
                let shut = !alone && self.shut(file);
                let head = if alone { 0. } else { HEAD };
                let sheet = self.sheets.get(&file.path).map(|(sheet, _)| sheet.clone()).filter(|_| !shut);
                // 한쪽에만 글이 있으면(새 파일, 지운 파일) 나눌 것이 없다.
                let split = self.split && self.wide && sheet.as_ref().is_some_and(|sheet| !sheet.old.is_empty() && !sheet.now.is_empty());
                let notes = self.notes_on(&file.path).map(|note| (note.side, note.line, (note.tall + ROOM * 2.) / ROW)).collect::<Vec<_>>();
                let places = sheet.as_ref().map(|sheet| places(&sheet.parts, self.opened.get(&file.path), split, &notes)).unwrap_or_default();
                let note = if shut { None } else { sheet.as_ref().map_or(Some(say!("Reading the file…").into()), |sheet| sheet.note.clone()) };
                let rows = length(&places);
                let tall = head + if note.is_some() { NOTE } else { 0. } + if rows > 0. { rows + TAIL } else { 0. };
                let leaf = Leaf { path: file.path.clone(), at, tall, head, shut, split, note, sheet, places };
                at += tall;
                leaf
            })
            .collect()
    }

    /// 화면의 높이에 맞춰 스크롤을 정한다. 돌려주는 것은 스크롤한 만큼과 양쪽이 마주 보는 자리.
    fn settle(&self, leaves: &[Leaf], tall: f32) -> [f32; 2] {
        let span = (leaves.last().map_or(0., Leaf::end) - tall).max(0.);
        let was = self.scrolled();
        let scrolled = self.aim.as_ref().and_then(|aim| aim.at(leaves, tall)).unwrap_or_else(|| was + self.anchor.borrow().moved(leaves)).clamp(0., span);
        if (scrolled - was).abs() > 0.01 {
            self.scroll.set_offset(point(self.scroll.offset().x, px(-scrolled * ROW)));
        }
        let beam = scrolled + beam(scrolled, span, tall);
        self.anchor.replace(Anchor::of(leaves, beam));
        self.beam.set(beam);
        [scrolled, beam]
    }

    /// 펼친 파일의 바뀐 곳을 차례로, 스크롤에서의 자리와 함께.
    fn spots(&self, changes: &Changes) -> Vec<(Aim, f32)> {
        let leaves = self.leaves(changes);
        let spots = |leaf: &Leaf| leaf.changes().enumerate().map(|(nth, place)| (Aim { path: leaf.path.clone(), what: What::Change(nth) }, leaf.body() + place.at)).collect::<Vec<_>>();
        leaves.iter().flat_map(spots).collect()
    }

    /// 바뀐 곳이 모두 몇이고, 단추로 찾아갔으면 그 가운데 몇 번째인가.
    pub fn count(&self, changes: &Changes) -> (usize, Option<usize>) {
        let spots = self.spots(changes);
        (spots.len(), spots.iter().position(|(spot, _)| self.aim.as_ref() == Some(spot)))
    }

    /// 지금 자리에서 다음(1) 또는 이전(-1) 바뀐 곳으로.
    pub fn step(&mut self, changes: &Changes, step: isize) {
        let spots = self.spots(changes);
        let next = match spots.iter().position(|(spot, _)| self.aim.as_ref() == Some(spot)) {
            Some(at) => at.checked_add_signed(step),
            None => {
                // 고르거나 펼친 것이 있으면 거기부터 찾는다. 글의 끝에 가까우면 마주 보는 높이는 이미 그 아래에 있다.
                let from = self.aim.as_ref().and_then(|aim| aim.place(&self.leaves(changes))).unwrap_or(self.beam.get() - 0.5);
                let passed = spots.iter().filter(|(_, at)| *at < from).count();
                if step > 0 { Some(passed) } else { passed.checked_sub(1) }
            }
        };
        if let Some((spot, _)) = next.and_then(|next| spots.into_iter().nth(next)) {
            self.aim = Some(spot);
        }
    }
}

/// 한쪽의 가로 자리. 모두 그림의 왼쪽 끝에서 잰다.
struct Column {
    /// 어느 쪽의 줄인가
    side: usize,
    area: [f32; 2],
    text: [f32; 2],
    /// 줄 번호 칸의 왼쪽 끝과, 어느 쪽의 번호를 적는가
    numbers: Vec<(f32, usize)>,
}

fn columns(leaf: &Leaf, sheet: &Sheet, width: f32) -> Vec<Column> {
    let width = width - MARKS;
    if leaf.split {
        let half = (width - RIBBON) / 2.;
        let right = half + RIBBON;
        return vec![
            Column { side: 0, area: [0., half], text: [0., half - NUMBERS], numbers: vec![(half - NUMBERS, 0)] },
            Column { side: 1, area: [right, width], text: [right + NUMBERS, width], numbers: vec![(right, 1)] },
        ];
    }
    let sides = [&sheet.old, &sheet.now].into_iter().enumerate().filter(|(_, lines)| !lines.is_empty()).map(|(side, _)| side);
    let numbers = sides.enumerate().map(|(i, side)| (i as f32 * NUMBERS, side)).collect::<Vec<_>>();
    let text = [numbers.len() as f32 * NUMBERS, width];
    [0, 1].map(|side| Column { side, area: [0., width], text, numbers: numbers.clone() }).into()
}

/// 마우스 밑에 있는 것.
#[derive(Clone, Debug, PartialEq)]
enum Under {
    /// 접어 둔 줄. 누르면 펼친다.
    Fold { path: SharedString, line: usize },
    /// 코드 한 줄. 줄 번호를 누르면 말을 단다.
    Line { path: SharedString, side: usize, line: usize, numbers: bool },
}

impl Under {
    fn presses(&self) -> bool {
        matches!(self, Self::Fold { .. } | Self::Line { numbers: true, .. })
    }
}

/// 한 번 그릴 것.
struct Page {
    leaves: Vec<Leaf>,
    aim: Option<Aim>,
    scrolled: f32,
    beam: f32,
    /// 옆으로 민 만큼
    slid: Pixels,
    under: Option<Under>,
    /// 고른 파일과 그 안에서의 처음과 끝
    picked: Option<(SharedString, [(Rank, usize); 2])>,
    theme: Theme,
}

impl Page {
    /// 화면에 걸친 파일과, 그 파일의 양쪽 줄이 시작하는 높이.
    fn visible(&self, height: f32) -> impl Iterator<Item = (&Leaf, &Sheet, [f32; 2])> {
        self.leaves.iter().filter(move |leaf| leaf.end() > self.scrolled && leaf.at < self.scrolled + height / ROW).filter_map(|leaf| {
            let drift = if leaf.split { drift(&leaf.places, self.beam - leaf.body(), self.scrolled - leaf.at) } else { [0.; 2] };
            Some((leaf, leaf.sheet.as_deref()?, drift.map(|drift| (leaf.body() - self.scrolled + drift) * ROW)))
        })
    }

    /// 줄에 단 말을 놓을 자리: 왼쪽, 위, 폭.
    fn boxes<'a>(&self, look: &'a Look, [width, height]: [f32; 2]) -> Vec<(&'a Note, [f32; 3])> {
        let mut out = vec![];
        for (leaf, sheet, top) in self.visible(height) {
            let columns = columns(leaf, sheet, width);
            for note in look.notes.iter().filter(|note| note.work == look.work && note.path == leaf.path) {
                let side = note.side;
                let Some(place) = leaf.places.iter().find(|place| (place.first[side]..place.first[side] + place.rows[side]).contains(&note.line)) else { continue };
                // 한 줄로 늘어놓으면 그대로인 줄은 후의 자리에만 있다.
                let on = if leaf.split || place.changes() { side } else { 1 };
                let y = top[on] + (place.top[on] + place.row(on, note.line - place.first[side]) + 1.) * ROW + ROOM;
                if y > -note.tall && y < height {
                    let [from, to] = columns[side].text;
                    out.push((note, [from + PAD / 2., y, (to - from - PAD).clamp(0., 560.)]));
                }
            }
        }
        out
    }

    /// 이 점에 있는 것. 그림의 왼쪽 위에서 잰다.
    fn under(&self, [x, y]: [f32; 2], [width, height]: [f32; 2]) -> Option<Under> {
        for (leaf, sheet, top) in self.visible(height) {
            for column in columns(leaf, sheet, width).iter().filter(|column| (column.area[0]..column.area[1]).contains(&x)) {
                let side = column.side;
                let rows = (y - top[side]) / ROW;
                let Some(place) = leaf.places.iter().filter(|place| leaf.shows(place, side)).find(|place| (place.top[side]..place.top[side] + place.high[side]).contains(&rows)) else { continue };
                let path = leaf.path.clone();
                if place.kind == PartKind::Fold {
                    return Some(Under::Fold { path, line: place.first[0] });
                }
                let rows = rows - place.top[side];
                let row = (0..place.rows[side]).rfind(|row| place.row(side, *row) <= rows).filter(|row| rows < place.row(side, *row) + 1.)?;
                let numbers = column.numbers.iter().any(|(from, _)| (*from..from + NUMBERS).contains(&x));
                return Some(Under::Line { path, side, line: place.first[side] + row, numbers });
            }
        }
        None
    }

    /// 이 파일에서 이 점에 가장 가까운 글자. side: 나란히 놓았을 때 고르고 있는 쪽.
    fn dot(&self, path: &SharedString, side: usize, [x, y]: [f32; 2], [width, height]: [f32; 2], window: &Window) -> Option<Dot> {
        let (leaf, sheet, top) = self.visible(height).find(|(leaf, ..)| leaf.path == *path)?;
        let sides = |place: &Place| [0, 1].map(|one| if leaf.split { one == side } else { leaf.shows(place, one) });
        let spans = leaf.places.iter().flat_map(|place| {
            let on = sides(place);
            [0, 1].into_iter().filter(move |one| on[*one] && place.rows[*one] > 0).map(move |one| (place, one, (y - top[one]) / ROW - place.top[one]))
        });
        // 칸의 위나 아래로 벗어났으면 그만큼 떨어진 것이다.
        let away = |(place, one, at): &(&Place, usize, f32)| (-at).max(at - place.high[*one]).max(0.);
        let (place, side, at) = spans.min_by(|a, b| away(a).total_cmp(&away(b)))?;
        let last = place.rows[side] - 1;
        let length = |row: usize| text_of(sheet, side, place.first[side] + row).map_or(0, |text| text.len());
        let dot = |row: usize, at: usize| Some(Dot { side, line: place.first[side] + row, at });
        if at < 0. || place.kind == PartKind::Fold && at < FOLD / 2. {
            return dot(0, 0);
        }
        if at >= place.high[side] || place.kind == PartKind::Fold {
            return dot(last, length(last));
        }
        let row = (0..=last).rfind(|row| place.row(side, *row) <= at).unwrap_or(0);
        let text = text_of(sheet, side, place.first[side] + row)?;
        let from = columns(leaf, sheet, width)[side].text[0] + PAD + f32::from(self.slid);
        dot(row, shape(&[(&text, self.theme.ink, None)], window).closest_index_for_x(px(x - from)))
    }

    fn paint(&self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        for (leaf, sheet, top) in self.visible(bounds.size.height.into()) {
            let columns = columns(leaf, sheet, bounds.size.width.into());
            self.bands(leaf, &columns, top, bounds, window);
            for column in &columns {
                self.lines(leaf, sheet, column, top[column.side], bounds, window, cx);
            }
        }
        self.marks(bounds, window);
    }

    /// 바뀐 곳의 바탕과 양쪽을 잇는 띠.
    fn bands(&self, leaf: &Leaf, columns: &[Column], top: [f32; 2], bounds: Bounds<Pixels>, window: &mut Window) {
        let theme = &self.theme;
        let height = f32::from(bounds.size.height);
        let spot = self.aim.as_ref().filter(|aim| aim.path == leaf.path).and_then(|aim| if let What::Change(nth) = aim.what { leaf.changes().nth(nth) } else { None }).map(|place| place.at);
        for place in &leaf.places {
            let mut spans = [0, 1].map(|side| {
                let y = top[side] + place.top[side] * ROW;
                [y, y + place.high[side] * ROW]
            });
            if spans[0][0].min(spans[1][0]) > height || spans[0][1].max(spans[1][1]) < 0. || place.kind == PartKind::Same {
                continue;
            }
            if place.kind == PartKind::Fold {
                // 접은 줄은 바뀐 것이 아니라서 칠하지 않고, 글 옆에 가는 선만 긋는다.
                let middle = spans.map(|[y, _]| y + FOLD / 2. * ROW);
                for (i, column) in columns.iter().enumerate().filter(|(i, _)| leaf.split || *i == 1) {
                    let from = if i == 0 || !leaf.split { column.text[0] + PAD + 172. } else { column.area[0] };
                    paint(area(bounds, [from, column.area[1].max(from)], [middle[column.side] - 0.5, middle[column.side] + 0.5]), theme.line, window);
                }
                if leaf.split {
                    thread(bounds, [columns[0].area[1], columns[1].area[0]], middle, theme.line, window);
                }
                continue;
            }
            let on = spot == Some(place.at);
            for column in columns {
                let span = spans[column.side];
                // 한 줄로 늘어놓을 때 뺀 줄은 회색, 더한 줄은 바뀐 것의 색으로 가른다.
                let kind = side_kind(leaf, place, column.side);
                if place.rows[column.side] > 0 {
                    paint(area(bounds, column.area, span), theme.change(kind), window);
                    for y in span.into_iter().filter(|_| on) {
                        paint(area(bounds, column.area, [y - 0.5, y + 0.5]), theme.change_line(kind), window);
                    }
                } else if leaf.split {
                    // 이쪽에는 없는 줄: 있었을 자리에 선만 긋는다.
                    spans[column.side] = [span[0] - 1., span[0] + 1.];
                    paint(area(bounds, column.area, spans[column.side]), theme.change_strong(kind), window);
                }
            }
            if leaf.split {
                let x = [columns[0].area[1], columns[1].area[0]];
                ribbon(bounds, x, spans, theme.change(place.kind), window);
                if on {
                    for edge in [0, 1] {
                        thread(bounds, x, spans.map(|span| span[edge]), theme.change_line(place.kind), window);
                    }
                }
            }
        }
    }

    fn lines(&self, leaf: &Leaf, sheet: &Sheet, column: &Column, top: f32, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let theme = &self.theme;
        let (side, height) = (column.side, f32::from(bounds.size.height));
        let lines = if side == 0 { &sheet.old } else { &sheet.now };
        let ends = self.picked.as_ref().filter(|(path, _)| *path == leaf.path).map(|(_, ends)| *ends);
        for (nth, place) in leaf.places.iter().enumerate().filter(|(_, place)| leaf.shows(place, side)) {
            let start = top + place.top[side] * ROW;
            if place.kind == PartKind::Fold {
                if !(leaf.split && side == 1) && start > -FOLD * ROW && start < height {
                    let text = format!("⋯  {}", say!("{n} unchanged lines", n = place.rows[side]));
                    let y = start + (FOLD - 1.) / 2. * ROW;
                    let inside = ends.is_some_and(|ends| leaf.cut(ends, (nth, side, place.first[side]), 1).is_some_and(|range| !range.is_empty()));
                    write(&[(text.as_str(), theme.faint, None)], inside.then_some((0..text.len(), true)), theme, area(bounds, column.text, [y, y + ROW]), px(PAD), window, cx);
                }
                continue;
            }
            let gaps = place.gaps[side].iter().map(|(_, high)| high).sum::<f32>();
            let shown = (-start / ROW - gaps).max(0.) as usize..((height - start) / ROW).ceil().clamp(0., place.rows[side] as f32) as usize;
            for i in shown {
                let y = start + place.row(side, i) * ROW;
                let band = |x: [f32; 2]| area(bounds, x, [y, y + ROW]);
                for (x, one) in &column.numbers {
                    if !leaf.split && place.changes() && *one != side {
                        continue;
                    }
                    if *one == side && self.under == Some(Under::Line { path: leaf.path.clone(), side, line: place.first[side] + i, numbers: true }) {
                        plus(band([*x, *x + NUMBERS]), theme, window);
                        continue;
                    }
                    number_in((place.first[*one] + i + 1).to_string(), band([*x, *x + NUMBERS]), theme.faint, window, cx);
                }
                let Some(line) = lines.get(place.first[side] + i) else { continue };
                let kind = side_kind(leaf, place, side);
                let pieces = line.iter().map(|piece| (piece.text.as_ref(), piece.look.map_or(theme.ink, |look| theme.code(look)), piece.mark.then(|| theme.change_strong(kind)))).collect::<Vec<_>>();
                let rank = (nth, side, place.first[side] + i);
                let picked = ends.and_then(|ends| Some((leaf.cut(ends, rank, line.iter().map(|piece| piece.text.len()).sum())?, rank < ends[1].0)));
                write(&pieces, picked, theme, band(column.text), px(PAD) + self.slid, window, cx);
            }
        }
    }

    /// 오른쪽 끝의 눈금: 모든 파일에서 바뀐 곳과 지금 보이는 곳.
    fn marks(&self, bounds: Bounds<Pixels>, window: &mut Window) {
        let [width, height] = [bounds.size.width, bounds.size.height].map(f32::from);
        let total = self.leaves.last().map_or(0., Leaf::end);
        if total * ROW <= height {
            return;
        }
        let y = |row: f32| row / total * height;
        paint(area(bounds, [width - MARKS, width], [y(self.scrolled), y(self.scrolled + height / ROW)]), Rgba { a: 0.08, ..self.theme.ink }, window);
        for leaf in &self.leaves {
            for place in leaf.changes() {
                let top = y(leaf.body() + place.at);
                paint(area(bounds, [width - MARKS + 3., width - 3.], [top, (top + 2.).max(y(leaf.body() + place.at + place.tall))]), self.theme.change_line(place.kind), window);
            }
        }
    }
}

fn side_kind(leaf: &Leaf, place: &Place, side: usize) -> PartKind {
    if !leaf.split && place.kind == PartKind::Changed && side == 0 { PartKind::Removed } else { place.kind }
}

fn area(bounds: Bounds<Pixels>, x: [f32; 2], y: [f32; 2]) -> Bounds<Pixels> {
    Bounds { origin: bounds.origin + point(px(x[0]), px(y[0])), size: size(px(x[1] - x[0]), px(y[1] - y[0])) }
}

fn paint(bounds: Bounds<Pixels>, color: Rgba, window: &mut Window) {
    window.paint_quad(fill(bounds, color));
}

/// 양쪽의 바뀐 곳을 잇는 띠.
fn ribbon(bounds: Bounds<Pixels>, [x0, x1]: [f32; 2], [left, right]: [[f32; 2]; 2], color: Rgba, window: &mut Window) {
    let at = |x: f32, y: f32| bounds.origin + point(px(x), px(y));
    let middle = (x0 + x1) / 2.;
    let mut band = PathBuilder::fill();
    band.move_to(at(x0, left[0]));
    band.cubic_bezier_to(at(x1, right[0]), at(middle, left[0]), at(middle, right[0]));
    band.line_to(at(x1, right[1]));
    band.cubic_bezier_to(at(x0, left[1]), at(middle, right[1]), at(middle, left[1]));
    band.close();
    if let Ok(path) = band.build() {
        window.paint_path(path, color);
    }
}

/// 양쪽의 한 높이씩을 잇는 가는 선.
fn thread(bounds: Bounds<Pixels>, [x0, x1]: [f32; 2], [left, right]: [f32; 2], color: Rgba, window: &mut Window) {
    let at = |x: f32, y: f32| bounds.origin + point(px(x), px(y));
    let middle = (x0 + x1) / 2.;
    let mut line = PathBuilder::stroke(px(1.));
    line.move_to(at(x0, left));
    line.cubic_bezier_to(at(x1, right), at(middle, left), at(middle, right));
    if let Ok(path) = line.build() {
        window.paint_path(path, color);
    }
}

fn shape(pieces: &[(&str, Rgba, Option<Rgba>)], window: &Window) -> gpui::ShapedLine {
    let text = pieces.iter().map(|(text, ..)| *text).collect::<String>();
    let runs = pieces
        .iter()
        .map(|(text, color, _)| TextRun { len: text.len(), font: font(MONO), color: Hsla::from(*color), background_color: None, underline: None, strikethrough: None })
        .collect::<Vec<_>>();
    window.text_system().shape_line(text.into(), px(TEXT), &runs, None)
}

/// 한 줄을 cell 안에만 적는다. picked: 고른 글자와, 줄바꿈까지 골랐는가. indent: 왼쪽 끝에서 떨어진 만큼. 바뀐 단어는 둥근 바탕을 깔고, 이어진 것은 하나로 깐다.
#[allow(clippy::too_many_arguments)]
fn write(pieces: &[(&str, Rgba, Option<Rgba>)], picked: Option<(Range<usize>, bool)>, theme: &Theme, cell: Bounds<Pixels>, indent: Pixels, window: &mut Window, cx: &mut App) {
    let line = shape(pieces, window);
    let origin = cell.origin + point(indent, px(0.));
    let mut marks: Vec<(usize, usize, Rgba)> = vec![];
    let mut at = 0;
    for (text, _, mark) in pieces {
        let end = at + text.len();
        match (mark, marks.last_mut()) {
            (Some(_), Some(last)) if last.1 == at => last.1 = end,
            (Some(color), _) => marks.push((at, end, *color)),
            _ => {}
        }
        at = end;
    }
    window.with_content_mask(Some(gpui::ContentMask { bounds: cell }), |window| {
        for (from, to, color) in marks {
            let [from, to] = [from, to].map(|i| line.x_for_index(i));
            window.paint_quad(fill(Bounds { origin: origin + point(from - px(1.), px(2.)), size: size(to - from + px(2.), px(ROW - 4.)) }, color).corner_radii(px(3.)));
        }
        if let Some((range, broken)) = picked {
            let [from, to] = [range.start, range.end].map(|i| line.x_for_index(i));
            window.paint_quad(fill(Bounds { origin: origin + point(from, px(0.)), size: size(to - from + if broken { px(TEXT / 2.) } else { px(0.) }, px(ROW)) }, theme.picked()));
        }
        line.paint(origin, px(ROW), TextAlign::Left, None, window, cx).ok();
    });
}

/// 줄 번호 자리에 뜨는, 말을 다는 단추.
fn plus(cell: Bounds<Pixels>, theme: &Theme, window: &mut Window) {
    let side = 16.;
    let box_ = Bounds { origin: cell.origin + point(cell.size.width - px(side + 8.), px((ROW - side) / 2.)), size: size(px(side), px(side)) };
    window.paint_quad(fill(box_, theme.ink).corner_radii(px(4.)));
    let center = box_.center();
    for (w, h) in [(8., 1.5), (1.5, 8.)] {
        paint(Bounds { origin: center - point(px(w / 2.), px(h / 2.)), size: size(px(w), px(h)) }, theme.panel, window);
    }
}

fn number_in(number: String, cell: Bounds<Pixels>, color: Rgba, window: &mut Window, cx: &mut App) {
    let line = shape(&[(&number, color, None)], window);
    line.paint(point(cell.right() - px(10.) - line.width(), cell.top()), px(ROW), TextAlign::Left, None, window, cx).ok();
}

impl Desk {
    pub fn diff(&self, changes: &Changes, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let look = &self.results.look;
        let leaves = look.leaves(changes);
        // 높이는 지난번에 놓인 것으로 안다. 달라졌으면 아래의 그림이 다시 그리게 한다.
        let known = look.scroll.bounds().size.height;
        let tall = f32::from(if known > px(0.) { known } else { window.viewport_size().height }) / ROW;
        let [scrolled, beam] = look.settle(&leaves, tall);

        let heads = leaves.iter().zip(look.files(changes)).filter(|(leaf, _)| leaf.head > 0. && leaf.end() > scrolled && leaf.at < scrolled + tall).map(|(leaf, file)| {
            // 보고 있는 파일의 머리는 위에 붙어 있다가, 파일이 끝나면 함께 밀려 올라간다.
            let y = (leaf.at - scrolled).max(0.).min(leaf.end() - leaf.head - scrolled);
            let line = |this: Stateful<Div>| this.border_color(theme.line);
            self.head(file, leaf.shut, look.others(changes, file), theme, cx)
                .map(|this| if y > 0. { line(this).border_t_1() } else { this.rounded_t(px(PANEL)) })
                .when(scrolled > leaf.at, |this| line(this).border_b_1())
                .absolute().top(px(y * ROW)).left_0().right(px(MARKS))
        }).collect::<Vec<_>>();
        let notes = leaves.iter().filter(|leaf| leaf.end() > scrolled && leaf.at < scrolled + tall).filter_map(|leaf| {
            let note = leaf.note.clone()?;
            Some(div().absolute().top(px((leaf.at + leaf.head - scrolled) * ROW)).left_0().right_0().h(px(NOTE * ROW)).flex().items_center().px(px(16.)).text_size(px(13.)).text_color(theme.muted).child(note))
        }).collect::<Vec<_>>();

        let text = window.text_system();
        let cell = text.ch_advance(text.resolve_font(&font(MONO)), px(TEXT)).unwrap_or(px(TEXT * 0.6));
        let longest = cell * look.sheets.values().map(|(_, longest)| *longest).max().unwrap_or(0) as f32 + px(PAD * 2. + MARKS);
        let rows = px(leaves.last().map_or(0., Leaf::end) * ROW);
        // 글 칸은 화면의 반(또는 전부)에서 줄 번호와 띠를 뺀 폭이다. 가장 긴 줄이 그보다 길면 그만큼 옆으로 밀린다.
        let (part, taken) = if look.split && look.wide { (0.5, NUMBERS + RIBBON / 2.) } else { (0., NUMBERS * 2.) };
        let scroller = div()
            .id("code")
            .absolute()
            .size_full()
            .overflow_scroll()
            .track_scroll(&look.scroll)
            .on_scroll(cx.listener(|this, _, _, cx| {
                this.results.look.aim = None;
                cx.notify();
            }))
            .flex()
            .child(div().flex_none().w(relative(part)).h(rows))
            .child(div().flex_none().w(longest + px(taken)).h(rows));

        // 지난번에 놓인 자리로 마우스 밑의 줄과 말을 단 칸의 자리를 안다.
        let frame = look.scroll.bounds();
        let mut page = Page { leaves, aim: look.aim.clone(), scrolled, beam, slid: look.scroll.offset().x, under: None, picked: None, theme: *theme };
        let width = f32::from(frame.size.width);
        let boxes = page.boxes(look, [width, tall * ROW]).into_iter().map(|(note, [x, y, width])| self.note_box(note, theme, cx).absolute().left(px(x)).top(px(y)).w(px(width))).collect::<Vec<_>>();
        page.under = look.hovered.borrow().as_ref().filter(|hover| hover.is_hovered(window)).and_then(|_| {
            let at = window.mouse_position() - frame.origin;
            page.under([at.x, at.y].map(f32::from), [width, tall * ROW])
        });
        let mut dragging = false;
        if let Some(pick) = look.pick.borrow_mut().as_mut() {
            // 스크롤해도 마우스 밑의 글자까지 고른다.
            if pick.dragging {
                let at = window.mouse_position() - frame.origin;
                pick.head = page.dot(&pick.path, pick.anchor.side, [at.x, at.y].map(f32::from), [width, tall * ROW], window).unwrap_or(pick.head);
            }
            let ends = page.leaves.iter().find_map(|leaf| leaf.ends(pick));
            dragging = pick.dragging && ends.is_some();
            page.picked = ends.map(|ends| (pick.path.clone(), ends));
        }
        let scroll = look.scroll.clone();
        let page = Rc::new(page);
        let (painter, desk) = (page.clone(), cx.weak_entity());
        let again = desk.clone();
        let hovered = look.hovered.clone();
        let picture = canvas(
            move |bounds, window, cx| {
                if (f32::from(bounds.size.height) / ROW - tall).abs() > 0.01 || bounds != frame {
                    // 그리는 도중에는 다시 그려 달라고 할 수 없다.
                    cx.defer(move |cx| {
                        again.update(cx, |_, cx| cx.notify()).ok();
                    });
                }
                let hitbox = window.insert_hitbox(bounds, HitboxBehavior::Normal);
                hovered.replace(Some(hitbox.clone()));
                hitbox
            },
            move |bounds, hitbox, window, cx| {
                window.with_content_mask(Some(gpui::ContentMask { bounds }), |window| painter.paint(bounds, window, cx));
                if let Some(under) = &page.under {
                    window.set_cursor_style(if under.presses() { CursorStyle::PointingHand } else { CursorStyle::IBeam }, &hitbox);
                }
                if let Some(to) = pull(&scroll, window).filter(|_| dragging) {
                    let desk = desk.clone();
                    window.on_next_frame(move |_, cx| {
                        desk.update(cx, |this, cx| {
                            this.results.look.aim = None;
                            scroll.set_offset(to);
                            cx.notify();
                        })
                        .ok();
                    });
                }
                let place = {
                    let page = page.clone();
                    move |pick: &Pick, at: gpui::Point<Pixels>, window: &Window| {
                        let at = at - bounds.origin;
                        page.dot(&pick.path, pick.anchor.side, [at.x, at.y].map(f32::from), [bounds.size.width, bounds.size.height].map(f32::from), window)
                    }
                };
                // 누르자마자 떼면 그 사이에 다시 그리지 않으므로, 끄는 중인지는 그때그때 본다.
                let drag = Rc::new({
                    let desk = desk.clone();
                    move |at: gpui::Point<Pixels>, done: bool, window: &Window, cx: &mut App| {
                        desk.update(cx, |this, cx| {
                            let mut pick = this.results.look.pick.borrow_mut();
                            let Some(on) = pick.as_mut().filter(|pick| pick.dragging) else { return };
                            on.head = place(on, at, window).unwrap_or(on.head);
                            on.dragging = !done;
                            if done && on.anchor == on.head {
                                *pick = None;
                            }
                            cx.notify();
                        })
                        .ok();
                    }
                });
                window.on_mouse_event({
                    let drag = drag.clone();
                    move |event: &MouseMoveEvent, phase, window, cx| {
                        if !phase.bubble() {
                            drag(event.position, !event.dragging(), window, cx);
                        }
                    }
                });
                window.on_mouse_event(move |event: &MouseUpEvent, phase, window, cx| {
                    if !phase.bubble() && event.button == MouseButton::Left {
                        drag(event.position, true, window, cx);
                    }
                });
                let under = {
                    let hitbox = hitbox.clone();
                    let page = page.clone();
                    move |at: gpui::Point<Pixels>, window: &Window| {
                        let at = at - bounds.origin;
                        hitbox.is_hovered(window).then(|| page.under([at.x, at.y].map(f32::from), [bounds.size.width, bounds.size.height].map(f32::from))).flatten()
                    }
                };
                let (find, moved, was) = (under.clone(), desk.clone(), page.under.clone());
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, window, cx| {
                    if phase.bubble() && find(event.position, window) != was {
                        moved.update(cx, |_, cx| cx.notify()).ok();
                    }
                });
                window.on_mouse_event(move |event: &MouseDownEvent, phase, window, cx| {
                    if event.button != MouseButton::Left {
                        return;
                    }
                    if !phase.bubble() {
                        // 어디든 새로 누르면 고른 것을 푼다.
                        if !event.modifiers.shift {
                            desk.update(cx, |this, cx| this.results.look.pick.take().map(|_| cx.notify())).ok();
                        }
                        return;
                    }
                    let Some(under) = under(event.position, window) else { return };
                    if let Under::Line { path, side, numbers: false, .. } = &under {
                        let at = event.position - bounds.origin;
                        let dot = page.dot(path, *side, [at.x, at.y].map(f32::from), [bounds.size.width, bounds.size.height].map(f32::from), window);
                        desk.update(cx, |this, cx| {
                            if let Some(dot) = dot {
                                this.results.look.grab(path, dot, event);
                            }
                            cx.notify();
                        })
                        .ok();
                        return;
                    }
                    // 누른 자리의 바탕이 초점을 가져가면 새로 연 칸에 쓸 수 없다.
                    window.prevent_default();
                    desk.update(cx, |this, cx| match under {
                        Under::Fold { path, line } => {
                            if let Some(changes) = &this.results.changes {
                                this.results.look.unfold(changes, &path, line);
                            }
                            cx.notify();
                        }
                        Under::Line { path, side, line, .. } => this.add_note(&path, side, line, window, cx),
                    })
                    .ok();
                });
            },
        )
        .absolute()
        .size_full();
        div().relative().flex_1().min_h_0().overflow_hidden().child(scroller).child(picture).children(notes).children(boxes).children(heads).into_any_element()
    }

    /// 파일의 머리. 누르면 접고 펼친다. others: 이 파일을 함께 고친 다른 태스크.
    fn head(&self, file: &Changed, shut: bool, others: Option<SharedString>, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let path = |name: &str| SharedString::from(format!("{name}/{}", file.path));
        let dir = (!file.dir.is_empty()).then(|| div().min_w_0().truncate().text_color(theme.faint).child(format!("{}/", file.dir)));
        let place = std::path::PathBuf::from(file.at.as_ref());
        let picked = file.clone();
        div()
            .id(path("head"))
            .group("head")
            // 머리 밑의 접힌 줄이 함께 눌리지 않게 한다.
            .block_mouse_except_scroll()
            .flex()
            .items_center()
            .gap(px(8.))
            .h(px(HEAD * ROW))
            .pl(px(12.))
            .pr(px(10.))
            .bg(theme.panel)
            .cursor_pointer()
            .child(icon(if shut { NEXT } else { CHEVRON }, 14., 2., theme.faint))
            .child(
                div()
                    .flex()
                    .min_w_0()
                    .text_size(px(13.))
                    .children(dir)
                    .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).text_color(color_of(file.how, theme)).when(file.how == How::Deleted, |this| this.line_through()).child(file.name.clone())),
            )
            .children(file.from.clone().map(|from| div().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(say!("was {name}", name = from))))
            .children(others.map(|others| div().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(others)))
            .child(div().flex_1())
            .when(file.how != How::Deleted, |this| {
                this.child(
                    div().invisible().group_hover("head", |style| style.visible()).child(
                        plain(path("reveal"), FOLDER, theme).tooltip(|_, cx| Hint::view(say!("Show in the folder"), cx)).on_click(move |_, _, cx| {
                            cx.stop_propagation();
                            cx.reveal_path(&place);
                        }),
                    ),
                )
            })
            .child(counts(file.added, file.removed, theme))
            .on_click(cx.listener(move |this, _, _, cx| this.fold_file(&picked, cx)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(kind: PartKind, old: (usize, usize), now: (usize, usize)) -> Part {
        Part { kind, old, now }
    }

    fn sample() -> Vec<Part> {
        vec![
            part(PartKind::Fold, (0, 50), (0, 50)),
            part(PartKind::Same, (50, 4), (50, 4)),
            part(PartKind::Changed, (54, 2), (54, 10)),
            part(PartKind::Same, (56, 30), (64, 30)),
            part(PartKind::Removed, (86, 5), (94, 0)),
            part(PartKind::Same, (91, 40), (94, 40)),
        ]
    }

    fn leaf(path: &'static str, at: f32, places: Vec<Place>) -> Leaf {
        Leaf { path: path.into(), at, tall: HEAD + length(&places) + TAIL, head: HEAD, shut: false, split: true, note: None, sheet: None, places }
    }

    #[test]
    fn faces_the_same_lines_at_the_beam_and_stays_in_the_box() {
        let places = places(&sample(), None, true, &[]);
        let total = FOLD + 4. + 10. + 30. + 5. + 40.;
        assert_eq!(length(&places), total);
        // 칸에 들어올 때는 양쪽 모두 위에, 나갈 때는 아래에 붙는다.
        assert_eq!([drift(&places, -5., 99.), drift(&places, 0., 99.)], [[0.; 2]; 2]);
        let ends = places.last().map(|place| [0, 1].map(|side| place.top[side] + place.high[side])).unwrap();
        let close = |a: [f32; 2], b: [f32; 2]| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 0.001);
        assert!(close(drift(&places, total + 5., 99.), ends.map(|end| total - end)));
        // 짧은 쪽은 긴 쪽이 다 지나갈 때까지 기다린다.
        assert!(close(drift(&places, FOLD + 4. + 10., 99.), [8., 0.]));
        // 첫 줄이 아직 보이면 그만큼만 내린다.
        assert_eq!([drift(&places, FOLD + 4. + 10., -3.), drift(&places, FOLD + 4. + 10., 2.)], [[0.; 2], [2., 0.]]);
        for step in 0..1000 {
            let [a, b] = [step, step + 1].map(|i| drift(&places, i as f32 / 10., 99.));
            assert!((0..2).all(|side| a[side] <= b[side] + 0.001 && b[side] - a[side] < 0.11 && b[side] <= total - ends[side] + 0.001), "{a:?} {b:?}");
        }
    }

    #[test]
    fn starts_at_the_top_and_ends_at_the_bottom() {
        for span in [6., 30., 400.] {
            assert_eq!([beam(0., span, 30.), beam(span, span, 30.)], [0., 30.]);
        }
        assert_eq!([beam(0., 0., 30.), beam(100., 400., 30.)], [0., 10.]);
    }

    #[test]
    fn opens_folds_and_stacks_both_sides_in_one_column() {
        let opened = HashSet::from([0]);
        assert_eq!(length(&places(&sample(), Some(&opened), true, &[])), 50. + 4. + 10. + 30. + 5. + 40.);
        let one = places(&sample(), None, false, &[]);
        assert_eq!(length(&one), FOLD + 4. + 12. + 30. + 5. + 40.);
        assert_eq!([one[2].top, one[4].top], [[5.4, 7.4], [47.4, 52.4]]);
    }

    #[test]
    fn copies_picked_code_across_sides_and_folds() {
        let lines = |texts: &[&str]| texts.iter().map(|text| vec![Piece { text: text.to_string().into(), look: None, mark: false }]).collect::<Vec<_>>();
        let parts = vec![part(PartKind::Fold, (0, 2), (0, 2)), part(PartKind::Changed, (2, 1), (2, 2)), part(PartKind::Same, (3, 1), (4, 1))];
        let sheet = Arc::new(Sheet { path: "a".into(), old: lines(&["one", "two", "낡은 줄", "end"]), now: lines(&["one", "two", "새 줄", "더한 줄", "end"]), parts, note: None });
        let shown = |split| Leaf { split, sheet: Some(sheet.clone()), ..leaf("a", 0., places(&sheet.parts, None, split, &[])) };
        let pick = |from: [usize; 3], to: [usize; 3]| {
            let [anchor, head] = [from, to].map(|[side, line, at]| Dot { side, line, at });
            Pick { path: "a".into(), anchor, head, dragging: false }
        };
        // 거꾸로 끌어도 같고, 접힌 줄도 든다.
        assert_eq!(shown(true).picked(&pick([1, 3, 6], [1, 1, 1])).as_deref(), Some("wo\n새 줄\n더한"));
        assert_eq!(shown(true).picked(&pick([0, 2, 0], [0, 3, 3])).as_deref(), Some("낡은 줄\nend"));
        assert_eq!(shown(false).picked(&pick([0, 2, 7], [1, 2, 3])).as_deref(), Some("줄\n새"));
        assert_eq!(shown(true).picked(&pick([1, 3, 6], [1, 3, 6])), None);
    }

    #[test]
    fn makes_room_under_a_line_with_a_note() {
        // 바뀐 곳에서는 단 쪽만, 그대로인 곳에서는 두 쪽 모두 띄운다. 접힌 곳에 달린 말은 펼쳐 보인다.
        let changed = &places(&sample(), None, true, &[(1, 56, 3.)])[2];
        assert_eq!((changed.high, changed.tall), ([2., 13.], 13.));
        assert_eq!([changed.row(1, 2), changed.row(1, 3)], [2., 6.]);
        let same = &places(&sample(), None, true, &[(0, 50, 3.)])[1];
        assert_eq!((same.high, same.row(1, 1)), ([7., 7.], 4.));
        assert_eq!(places(&sample(), None, true, &[(1, 10, 3.)])[0].kind, PartKind::Same);
        assert_eq!(length(&places(&sample(), None, false, &[(0, 54, 3.)])), FOLD + 4. + 15. + 30. + 5. + 40.);
    }

    #[test]
    fn keeps_what_you_read_in_place_when_lines_above_it_change() {
        let shown = |opened: Option<&HashSet<usize>>, split| {
            let first = leaf("a", 0., places(&sample(), opened, split, &[]));
            let second = leaf("b", first.end(), places(&sample(), None, split, &[]));
            vec![first, second]
        };
        let before = shown(None, true);
        let anchor = Anchor::of(&before, before[1].body() + FOLD + 4. + 3.);
        assert_eq!((anchor.path.as_ref(), anchor.place), ("b", Some((PartKind::Changed, 54))));
        assert_eq!(anchor.moved(&before), 0.);
        // 위 파일의 접힌 줄을 펼치면 그만큼, 한 줄로 바꾸면 위에 더 쌓인 만큼 내려간다.
        let close = |a: f32, b: f32| assert!((a - b).abs() < 0.001, "{a} {b}");
        close(anchor.moved(&shown(Some(&HashSet::from([0])), true)), 50. - FOLD);
        close(anchor.moved(&shown(None, false)), 2.);
        // 보던 파일이 접히면 그 머리로, 없어지면 그 자리에.
        close(anchor.moved(&[leaf("b", 0., vec![])]), -anchor.at);
        assert_eq!(anchor.moved(&[leaf("c", 0., vec![])]), 0.);
    }

    #[test]
    fn shows_only_what_one_task_changed() {
        let file = |path: &str, by: &[&str]| serde_json::json!({ "path": path, "at": path, "name": path, "dir": "", "how": "changed", "added": 1, "removed": 0, "by": by });
        let changes = |tasks: &[[&str; 2]]| -> Changes {
            let tasks = tasks.iter().map(|[id, title]| serde_json::json!({ "id": id, "title": title, "added": 1, "removed": 0 })).collect::<Vec<_>>();
            serde_json::from_value(serde_json::json!({ "added": 3, "removed": 0, "tasks": tasks, "files": [file("a", &["one"]), file("b", &["two", "one"]), file("c", &[""])] })).unwrap()
        };
        let all = changes(&[["one", "One"], ["two", "Two"], ["", "No task recorded"]]);
        let seen = |look: &Look| look.files(&all).map(|file| file.path.to_string()).collect::<String>();
        let mut look = Look::default();
        assert_eq!((seen(&look), look.others(&all, &all.files[1])), ("abc".into(), None));
        look.choose(&all, Some("two".into()));
        assert_eq!((seen(&look), look.here(), look.others(&all, &all.files[1])), ("b".into(), "b".into(), Some("also changed by One".into())));
        look.choose(&all, Some("".into()));
        assert_eq!(seen(&look), "c");
        // 고른 태스크가 고친 것이 없어지면 다시 모두 보인다.
        look.keep(&changes(&[]));
        assert_eq!(seen(&look), "abc");
        look.choose(&all, Some("gone".into()));
        assert_eq!(seen(&look), "abc");
    }
}
