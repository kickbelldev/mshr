//! 다리(bridge/features/map/scene.ts)가 보내는 화면 한 장. 모양은 그쪽의 `Scene`과 짝이다.

use std::{collections::HashMap, sync::Arc};

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::words::Language;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Done,
    Failed,
    Blocked,
    Working,
    User,
    Lead,
    Member,
    Queued,
    #[default]
    Pending,
    Removed,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Mark {
    pub icon: Option<SharedString>,
    pub logo: Option<SharedString>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Row {
    pub id: SharedString,
    pub title: SharedString,
    pub mono: bool,
    pub tone: Tone,
    pub look: SharedString,
    pub icon: SharedString,
    pub mark: Mark,
    pub by: Option<SharedString>,
    pub note: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Item {
    #[serde(flatten)]
    pub row: Row,
    pub about: SharedString,
    pub selected: bool,
    pub dim: bool,
    pub fresh: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Column {
    pub label: SharedString,
    pub mark: Mark,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Branch {
    pub label: Option<SharedString>,
    pub fresh: bool,
    pub items: Vec<Item>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Fold {
    pub label: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub id: SharedString,
    pub name: SharedString,
    pub labeled: bool,
    pub count: usize,
    pub fresh: bool,
    pub label_width: f32,
    pub column_widths: Vec<f32>,
    pub columns: Vec<Column>,
    pub rows: Vec<Branch>,
    pub fold: Option<Fold>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Cell {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    /// 제목 아래에 무엇을 하는지, 왜 실패했는지까지 보인다.
    #[serde(default)]
    pub big: bool,
    pub item: Option<Item>,
    pub table: Option<Table>,
    /// 이 칸에서 답할 물음
    pub ask: Option<SharedString>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeTone {
    Plain,
    Live,
    Next,
    Hot,
    Dim,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Edge {
    #[serde(deserialize_with = "steps")]
    pub d: Vec<Step>,
    pub tone: EdgeTone,
}

/// layout.ts가 쓰는 SVG 경로 명령. 좌표는 모두 절대 좌표다.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    Move([f32; 2]),
    Line([f32; 2]),
    Curve([f32; 6]),
}

fn steps<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Vec<Step>, D::Error> {
    let text = String::deserialize(from)?;
    parse_steps(&text).ok_or_else(|| serde::de::Error::custom(format!("unreadable path: {text}")))
}

fn parse_steps(text: &str) -> Option<Vec<Step>> {
    let starts: Vec<usize> = text.match_indices(['M', 'L', 'C']).map(|(i, _)| i).collect();
    let mut steps = Vec::with_capacity(starts.len());
    for (n, &start) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(text.len());
        let numbers = text[start + 1..end]
            .split([',', ' '])
            .filter(|part| !part.is_empty())
            .map(|part| part.parse::<f32>().ok())
            .collect::<Option<Vec<f32>>>()?;
        steps.push(match text.as_bytes()[start] {
            b'M' => Step::Move(numbers.try_into().ok()?),
            b'L' => Step::Line(numbers.try_into().ok()?),
            _ => Step::Curve(numbers.try_into().ok()?),
        });
    }
    matches!(steps.first(), Some(Step::Move(_))).then_some(steps)
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Right,
    Down,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BlockKind {
    Text,
    Heading,
    Item,
    Quote,
    Code,
    Table,
    Image,
    Rule,
}

/// 그림 파일과 그 크기.
#[derive(Clone, Debug, Deserialize)]
pub struct Picture {
    pub file: SharedString,
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Run {
    pub text: SharedString,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub code: bool,
    pub link: Option<SharedString>,
    /// 컨텍스트의 이 파일로 이어진다. missing이면 아직 없는 노트의 이름이다.
    pub note: Option<SharedString>,
    #[serde(default)]
    pub missing: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Block {
    pub kind: BlockKind,
    pub runs: Vec<Run>,
    /// 목록에서 들어간 만큼, 제목이면 그 단계
    #[serde(default)]
    pub depth: usize,
    pub mark: Option<SharedString>,
    /// 표의 줄마다의 칸. 첫 줄은 제목이다.
    #[serde(default)]
    pub rows: Vec<Vec<Vec<Run>>>,
    pub picture: Option<Picture>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Party {
    pub name: SharedString,
    pub id: Option<SharedString>,
    pub mark: Option<Mark>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AskKind {
    Answer,
    Approval,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Choice {
    pub text: SharedString,
    pub pick: SharedString,
    pub recommended: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Basis {
    pub row: Row,
    pub summary: Option<SharedString>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Ask {
    pub key: SharedString,
    pub kind: AskKind,
    pub id: Option<SharedString>,
    pub who: Party,
    pub question: Vec<Block>,
    pub context: Vec<Block>,
    pub options: Vec<Choice>,
    pub basis: Vec<Basis>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Said {
    pub from: Party,
    pub to: Vec<Party>,
    pub when: SharedString,
    pub text: Vec<Block>,
    pub answer: Option<Vec<Block>>,
    pub note: Option<SharedString>,
}

/// 결과나 할 일.
#[derive(Clone, Debug, Deserialize)]
pub struct Top {
    pub blocks: Vec<Block>,
    pub error: bool,
}

/// 접어 둔 한 줄과, 펼치면 나오는 것.
#[derive(Clone, Debug, Deserialize)]
pub struct Drawer {
    pub title: SharedString,
    pub hint: SharedString,
    #[serde(default)]
    pub mono: bool,
    pub blocks: Option<Vec<Block>>,
    pub rows: Option<Vec<Row>>,
    pub said: Option<Vec<Said>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Detail {
    pub row: Row,
    pub status: SharedString,
    pub top: Vec<Top>,
    pub folds: Vec<Drawer>,
    pub mend: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLook {
    Error,
    Added,
    Removed,
    Head,
}

#[derive(Clone, Debug, Deserialize)]
pub struct LogLine {
    pub text: SharedString,
    pub look: Option<LogLook>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DoingState {
    Open,
    Done,
    Failed,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Doing {
    pub id: SharedString,
    pub icon: SharedString,
    pub verb: SharedString,
    pub what: SharedString,
    pub state: DoingState,
    pub added: usize,
    pub removed: usize,
    pub lines: Vec<LogLine>,
    pub open: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StepShown {
    Said(Vec<Block>),
    Did(Doing),
}

#[derive(Clone, Debug, Deserialize)]
pub struct View {
    pub label: SharedString,
    pub title: Option<SharedString>,
    pub about: Option<SharedString>,
    pub note: Option<SharedString>,
    pub steps: Option<Vec<StepShown>>,
    pub excerpt: Option<Vec<LogLine>>,
    pub log: Option<Arc<Vec<LogLine>>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Touched {
    pub path: SharedString,
    /// 코드 탭에서 이 파일의 경로
    pub code: Option<SharedString>,
    pub added: usize,
    pub removed: usize,
}

/// 고른 태스크가 하고 있는 일 (bridge/features/task/task.ts의 `TaskNow`).
#[derive(Clone, Debug, Deserialize)]
pub struct TaskNow {
    pub id: SharedString,
    pub live: bool,
    pub views: Vec<View>,
    pub files: Vec<Touched>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Stat {
    pub value: SharedString,
    pub name: SharedString,
    pub failed: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Map {
    pub stats: Vec<Stat>,
    pub width: f32,
    pub height: f32,
    pub direction: Direction,
    pub edges: Vec<Edge>,
    pub cells: Vec<Cell>,
    /// 아직 시작하지 않은 계획
    pub draft: bool,
    pub asks: Vec<Ask>,
    pub messages: Vec<Said>,
    pub detail: Option<Detail>,
}

impl Map {
    /// 카드에 자리가 없어 아래쪽에서 답할 물음.
    pub fn loose_asks(&self) -> impl Iterator<Item = &Ask> {
        self.asks.iter().filter(|ask| !self.cells.iter().any(|cell| cell.ask.as_ref() == Some(&ask.key)))
    }
}

/// 사용자를 불러야 할 일 (bridge/features/board/notices.ts). gone: 더는 부를 일이 아니라 띄워 둔 알림을 거둘 것.
#[derive(Clone, Debug, Deserialize)]
pub struct News {
    pub show: Vec<Notice>,
    pub gone: Vec<SharedString>,
}

/// key: 어느 일인가 (Work의 key).
#[derive(Clone, Debug, Deserialize)]
pub struct Notice {
    pub key: SharedString,
    pub title: SharedString,
    pub body: SharedString,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeadAction {
    Stop,
    Resume,
    Begin,
    /// 새로 쓴 스킬을 읽는다.
    Read,
    /// 실패한 태스크를 고치거나 다시 돌린다.
    Mend,
}

/// 사용자와 리드가 나눈 말 하나.
#[derive(Clone, Debug, Deserialize)]
pub struct Talk {
    pub mine: bool,
    pub text: Vec<Block>,
    /// 무엇이 실패했다는 말
    pub failed: bool,
}

/// 앱에서 맡긴 요청과 그 일을 이끄는 에이전트.
#[derive(Clone, Debug, Deserialize)]
pub struct Request {
    pub key: SharedString,
    pub talk: Vec<Talk>,
    pub agent: Mark,
    /// 아래쪽 칸에 보일 한 줄과, 나눈 말이 다 보일 때 그 끝에 적을 지금 하는 일
    pub line: SharedString,
    pub doing: Option<SharedString>,
    pub working: bool,
    pub failed: bool,
    pub action: Option<LeadAction>,
    /// 이 일이 쓴 스킬의 초안
    pub draft: Option<SharedString>,
    /// 실패한 태스크들. action이 Mend일 때만 있다.
    #[serde(default)]
    pub broken: Vec<SharedString>,
    /// 일이 다 끝났을 때의 보고
    pub report: Option<Report>,
    /// 따로 고친 것을 사용자가 자기 폴더에 넣을 수 있다.
    pub take: Option<Take>,
    /// 폴더 없이 맡긴 일이라, 결과를 사용자가 고른 곳에 저장한다.
    #[serde(default)]
    pub keep: bool,
    /// 만든 브랜치를 아직 올리지 않았다.
    #[serde(default)]
    pub waits: bool,
    /// 올린 풀 리퀘스트
    #[serde(default)]
    pub pulls: Vec<Pull>,
}

/// checks: 통과한 명령들.
#[derive(Clone, Debug, Deserialize)]
pub struct Report {
    pub text: Vec<Block>,
    pub checks: Vec<Check>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Check {
    pub id: SharedString,
    pub title: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Pull {
    pub label: SharedString,
    pub url: SharedString,
}

/// 풀 리퀘스트로 올리기 전에 보일 것 (bridge/features/handover/pull-requests.ts의 `Proposal`).
#[derive(Clone, Debug, Deserialize)]
pub struct Proposal {
    pub key: SharedString,
    pub about: SharedString,
    pub title: String,
    pub body: String,
    pub notes: Vec<SharedString>,
}

/// 고친 폴더를 열 수 있는 앱.
#[derive(Clone, Debug, Deserialize)]
pub struct Opener {
    pub id: SharedString,
    pub label: SharedString,
    pub kind: OpenerKind,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpenerKind {
    Editor,
    Terminal,
    Folder,
}

/// clash: 사용자도 같은 곳을 고쳐 넣지 못했다는 말. pull: 더할 수 있는 풀 리퀘스트.
#[derive(Clone, Debug, Deserialize)]
pub struct Take {
    pub clash: Option<SharedString>,
    pub pull: Option<SharedString>,
}

/// 앱 밖에서 하던 일. 여기서 말을 쓰면 앱이 리드를 붙여 이어 한다.
#[derive(Clone, Debug, Deserialize)]
pub struct Join {
    pub key: SharedString,
    /// 다른 곳에서 아직 돌고 있다. 가져오겠다고 한 뒤에만 말을 쓸 수 있다.
    pub held: Option<Held>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Held {
    pub mark: Mark,
    pub line: SharedString,
}

/// 보고 있는 일이 속한 곳. 프로젝트가 없으면 폴더 이름이다.
#[derive(Clone, Debug, Deserialize)]
pub struct Home {
    pub id: Option<SharedString>,
    pub name: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Scene {
    pub title: SharedString,
    pub home: Option<Home>,
    pub message: Option<SharedString>,
    pub caption: SharedString,
    pub request: Option<Request>,
    pub join: Option<Join>,
    pub plan: SharedString,
    pub map: Option<Map>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Work {
    pub key: SharedString,
    pub title: SharedString,
    pub detail: SharedString,
    /// 속한 프로젝트. 없으면 빈 글이다.
    pub project: SharedString,
    /// 묶음의 제목만으로 알 수 없을 때, 어느 프로젝트나 폴더의 일인지
    pub place: SharedString,
    /// 태스크 가운데 끝난 것의 비율
    pub share: Option<f32>,
    pub when: SharedString,
    pub tone: Tone,
    pub look: SharedString,
    pub icon: SharedString,
    /// 돌고 있어 치우거나 지울 수 없다.
    pub busy: bool,
    pub archived: bool,
    /// 앱이 기록을 갖고 있어 지울 수 있다.
    pub own: bool,
    /// 아직 사용자의 폴더에 넣지 않은 것이 있다.
    pub unsaved: bool,
    /// 폴더 없이 맡긴 일이라, 지우면 만든 것도 사라진다.
    pub loose: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GroupKind {
    /// 프로젝트와 상관없이 사용자를 기다리는 일
    You,
    Project,
    /// 어느 프로젝트에도 속하지 않은 일
    Loose,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Group {
    pub id: SharedString,
    pub kind: GroupKind,
    pub title: SharedString,
    pub works: Vec<Work>,
    /// 접혀서 보이지 않는 끝난 일의 수
    pub more: usize,
    /// 모두 펼쳤다.
    pub wide: bool,
    pub archive: Option<Archive>,
}

/// 치워 둔 일들. 접혀 있으면 works에는 보고 있는 것만 있다.
#[derive(Clone, Debug, Deserialize)]
pub struct Archive {
    pub count: usize,
    pub works: Vec<Work>,
    pub open: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Project {
    pub id: SharedString,
    pub name: SharedString,
    pub folders: Vec<Folder>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Folder {
    pub path: SharedString,
    pub label: SharedString,
    /// 사본(worktree)을 만들어 고칠 수 있다. 커밋이 있는 Git 저장소만 된다. 프로젝트의 폴더에만 있다.
    #[serde(default)]
    pub apart: bool,
    /// 사본을 만들면 에이전트보다 먼저 돌릴 준비 명령. 이것도 프로젝트의 폴더에만 있다.
    #[serde(default)]
    pub setup: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Agent {
    pub name: SharedString,
    pub label: SharedString,
    pub logo: SharedString,
    pub ready: bool,
    /// 고를 수 있는 모델. 없으면 에이전트의 설정을 따를 뿐이다.
    pub models: Vec<Model>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Model {
    pub id: SharedString,
    pub label: SharedString,
}

/// 왼쪽 목록과, 새 요청에서 고를 수 있는 것.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Works {
    pub groups: Vec<Group>,
    pub at: SharedString,
    pub projects: Vec<Project>,
    /// 고르지 않았을 때의 프로젝트
    pub first: Option<SharedString>,
    /// 최근에 쓴 폴더
    pub folders: Vec<Folder>,
    pub agents: Vec<Agent>,
    pub openers: Vec<Opener>,
    pub shelf: Shelf,
    pub settings: AllSettings,
}

/// 설정. 어느 값이 이기는지는 @mshr/settings가 정하고 여기서는 합친 값을 받는다. 모양은 bridge/features/settings/settings.ts의 `SettingsDesk`와 짝이다.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct AllSettings {
    /// 모든 프로젝트의 기본값
    all: SettingsLayer,
    projects: HashMap<SharedString, SettingsLayer>,
}

#[derive(Clone, Debug, Default, Deserialize)]
struct SettingsLayer {
    /// 그 자리에서 고른 것만
    chosen: HashMap<SharedString, serde_json::Value>,
    now: Settings,
}

/// 실제로 쓸 값. 설정을 더하면 여기에도 한 줄을 더한다. 언어는 words.rs가 안다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Settings {
    pub apart: bool,
    pub review: bool,
    pub confirm: bool,
}

impl AllSettings {
    /// 이 프로젝트에서 쓸 값. 프로젝트가 없으면 모든 프로젝트의 기본값이다.
    pub fn of(&self, project: Option<&SharedString>) -> &Settings {
        &project.and_then(|id| self.projects.get(id)).unwrap_or(&self.all).now
    }

    /// 이 프로젝트에서 따로 고른 것. 기본값을 따르면 None이다.
    pub fn chosen(&self, project: &SharedString, name: &str) -> Option<bool> {
        self.projects.get(project)?.chosen.get(name)?.as_bool()
    }
}

/// 이 컴퓨터의 스킬. 모양은 bridge/features/skills/skills.ts의 `Shelf`와 짝이다.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Shelf {
    pub drafts: Vec<SkillDraft>,
    /// 가까운 것부터: 프로젝트의 것, 저장소의 것, 전역
    pub skills: Vec<Skill>,
    pub homes: Vec<SkillHome>,
}

impl Shelf {
    pub fn find(&self, key: &str) -> Option<&Skill> {
        self.skills.iter().find(|skill| *skill.key == *key)
    }

    /// 어느 프로젝트에서나 쓸 수 있는 스킬.
    pub fn global(&self) -> impl Iterator<Item = &Skill> {
        self.skills.iter().filter(|skill| skill.at.is_empty() && skill.only.is_none())
    }

    /// 이 프로젝트의 이 폴더에서 시작하는 일에 쓸 수 있는 스킬. 이름이 같으면 가까운 자리의 것 하나만.
    pub fn usable(&self, project: Option<&SharedString>, folder: Option<&SharedString>) -> Vec<&Skill> {
        let mut seen = std::collections::HashSet::new();
        let there = |skill: &&Skill| match &skill.only {
            None => true,
            Some(only) => folder.is_some_and(|folder| only.contains(folder)) || skill.own && project.is_some_and(|project| skill.at.contains(project)),
        };
        self.skills.iter().filter(there).filter(|skill| seen.insert(&skill.name)).collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Loose {
    Gather,
    /// 내용이 서로 달라 남길 것을 골라야 한다.
    Choose,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Skill {
    pub key: SharedString,
    pub name: SharedString,
    pub about: SharedString,
    pub note: SharedString,
    pub group: SharedString,
    /// 이 에이전트만 쓴다.
    pub app: Option<SharedString>,
    /// 이 프로젝트들의 화면에 보인다. 비어 있으면 설정 화면에 보인다.
    pub at: Vec<SharedString>,
    /// 새 일마다 챙겨 주는 프로젝트
    pub picked: Vec<SharedString>,
    pub own: bool,
    pub only: Option<Vec<SharedString>>,
    /// 앱에서 고치고 지울 수 있다.
    pub mine: bool,
    /// 모든 에이전트가 쓰지는 못한다.
    pub loose: Option<Loose>,
}

/// 에이전트가 쓰고 사용자가 아직 저장하지 않은 스킬.
#[derive(Clone, Debug, Deserialize)]
pub struct SkillDraft {
    pub key: SharedString,
    pub name: SharedString,
    pub about: SharedString,
    pub note: SharedString,
    pub ready: bool,
    pub at: Vec<SharedString>,
}

/// 새 스킬을 둘 수 있는 곳.
#[derive(Clone, Debug, Deserialize)]
pub struct SkillHome {
    pub key: SharedString,
    pub label: SharedString,
    pub about: SharedString,
    pub at: Vec<SharedString>,
}

/// 펼쳐 읽는 스킬. text: 파일 그대로. about, body: 고칠 글. page: 꾸며서 보일 글.
#[derive(Clone, Debug, Deserialize)]
pub struct Reading {
    pub key: SharedString,
    pub facts: SharedString,
    pub notes: Vec<SharedString>,
    pub path: SharedString,
    pub text: SharedString,
    pub home: Option<SharedString>,
    pub about: String,
    pub body: String,
    pub page: Vec<Block>,
}

/// 모으면 무엇이 바뀌는지. 아직 아무것도 옮기지 않았다.
#[derive(Clone, Debug, Deserialize)]
pub struct Gathering {
    pub items: Vec<GatherItem>,
    pub left: Vec<SharedString>,
    pub ready: usize,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GatherItem {
    pub key: SharedString,
    pub name: SharedString,
    pub steps: Vec<SharedString>,
    pub notes: Vec<SharedString>,
    /// 내용이 서로 다르면 남길 것을 고른다.
    pub versions: Vec<SkillVersion>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SkillVersion {
    pub place: SharedString,
    pub label: SharedString,
    pub facts: SharedString,
    pub keep: bool,
    pub text: SharedString,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShelfWork {
    Gather,
    Write,
    Amend,
    Scrap,
    Save,
    Read,
    Discard,
}

/// 스킬 폴더를 바꾸는 일이 끝났다.
#[derive(Clone, Debug, Deserialize)]
pub struct Shelved {
    pub what: ShelfWork,
    pub ok: bool,
    pub note: SharedString,
}

/// 옮긴 작업이 쓰는 폴더 가운데 새 프로젝트에 없는 것.
#[derive(Clone, Debug, Deserialize)]
pub struct Moved {
    pub project: SharedString,
    pub name: SharedString,
    pub missing: Vec<Folder>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Started {
    pub ok: bool,
    pub note: SharedString,
}

/// 보낸 답이 기록됐는지.
#[derive(Clone, Debug, Deserialize)]
pub struct Replied {
    pub key: SharedString,
    pub ok: bool,
    pub closed: bool,
    pub note: SharedString,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum How {
    Added,
    Deleted,
    Changed,
    Renamed,
}

/// 무엇으로 보일까 (bridge/lib/kinds.ts). File은 앱이 그리지 못해 다른 앱에서 연다.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Doc,
    Table,
    Image,
    File,
    #[default]
    Code,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Changed {
    /// 화면에 적는 경로. 여러 저장소가 바뀌었으면 저장소의 이름으로 시작해 서로 겹치지 않는다.
    pub path: SharedString,
    /// 절대 경로
    pub at: SharedString,
    pub name: SharedString,
    pub dir: SharedString,
    pub from: Option<SharedString>,
    pub how: How,
    pub added: usize,
    pub removed: usize,
    #[serde(default)]
    pub kind: Kind,
    /// 다른 결과를 만드는 데 쓴 중간 자료
    #[serde(default)]
    pub step: bool,
    /// 고친 태스크들. 모르면 빈 이름 하나.
    pub by: Vec<SharedString>,
    /// 많이 바뀌어 펼칠 때 읽는 파일
    #[serde(default)]
    pub large: bool,
}

/// 한 태스크가 고친 파일들 (bridge/features/results/changes.ts의 `Share`). id가 비었으면 어느 태스크가 고쳤는지 모르는 것들이다.
#[derive(Clone, Debug, Deserialize)]
pub struct Share {
    pub id: SharedString,
    pub title: SharedString,
    pub added: usize,
    pub removed: usize,
}

/// 코드에서 무엇인지. 색을 고르는 데 쓴다.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Token {
    Keyword,
    String,
    Comment,
    Number,
    Name,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Piece {
    pub text: SharedString,
    pub look: Option<Token>,
    /// 바뀐 줄 안에서 바뀐 단어
    #[serde(default)]
    pub mark: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PartKind {
    Same,
    Fold,
    Changed,
    Added,
    Removed,
}

/// 전과 후의 같은 자리. 각각 (시작하는 줄, 줄 수).
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Part {
    pub kind: PartKind,
    pub old: (usize, usize),
    pub now: (usize, usize),
}

/// 한 파일의 전과 후 (bridge/features/results/changes.ts의 `Sheet`). note: 줄로 보일 수 없거나 다 보이지 않는 까닭.
#[derive(Clone, Debug, Deserialize)]
pub struct Sheet {
    pub path: SharedString,
    pub old: Vec<Vec<Piece>>,
    pub now: Vec<Vec<Piece>>,
    pub parts: Vec<Part>,
    pub note: Option<SharedString>,
}

/// 보고 있는 일이 바꾼 파일 (bridge/features/results/changes.ts의 `Changes`). 코드는 파일마다 따로 온다.
#[derive(Clone, Debug, Deserialize)]
pub struct Changes {
    pub added: usize,
    pub removed: usize,
    /// 골라 볼 태스크. 나눌 것이 없으면 비어 있다.
    pub tasks: Vec<Share>,
    pub files: Vec<Changed>,
    /// 먼저 보일 결과. 없으면 코드다.
    pub first: Option<SharedString>,
}

/// 나란히 보일 그림 하나. path는 Changed의 것이다.
#[derive(Clone, Debug, Deserialize)]
pub struct Shot {
    pub path: SharedString,
    pub name: SharedString,
    #[serde(flatten)]
    pub picture: Picture,
}

/// 고른 결과를 그릴 것 (bridge/features/results/results.ts의 `Page`). 종류에 맞는 것 하나만 있다.
#[derive(Clone, Debug, Deserialize)]
pub struct Page {
    pub path: SharedString,
    #[serde(default)]
    pub blocks: Vec<Block>,
    #[serde(default)]
    pub rows: Vec<Vec<SharedString>>,
    #[serde(default)]
    pub pictures: Vec<Shot>,
    pub bytes: Option<u64>,
    pub note: Option<SharedString>,
}

/// 컨텍스트 폴더의 파일 하나.
#[derive(Clone, Debug, Deserialize)]
pub struct Filed {
    pub path: SharedString,
    pub name: SharedString,
    pub kind: Kind,
    /// 찾았을 때, 그 말이 있는 줄
    pub line: Option<SharedString>,
}

/// 보고 있는 프로젝트의 컨텍스트 폴더 (bridge/features/context/project-page.ts의 `Folder`).
#[derive(Clone, Debug, Deserialize)]
pub struct Papers {
    pub project: SharedString,
    pub files: Vec<Filed>,
    /// 비어 있는 것까지
    pub folders: Vec<SharedString>,
}

/// 고른 파일 (bridge/features/context/project-page.ts의 `Note`).
#[derive(Clone, Debug, Deserialize)]
pub struct Leaf {
    pub project: SharedString,
    /// 여기서 고칠 수 없는 파일이면 없다.
    pub text: Option<String>,
    pub page: Arc<Page>,
    pub kind: Kind,
    pub name: SharedString,
    pub when: SharedString,
    pub work: Option<SharedString>,
    pub rules: bool,
    pub back: Vec<Backlink>,
}

/// 여기로 이어진 파일과, 그 링크가 있는 줄.
#[derive(Clone, Debug, Deserialize)]
pub struct Backlink {
    pub path: SharedString,
    pub name: SharedString,
    pub kind: Kind,
    pub line: Vec<Run>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Found {
    pub text: SharedString,
    pub hits: Vec<Filed>,
}

/// 쓴 노트를 저장했거나 못 했다. now: 그새 에이전트가 고쳤으면 지금의 글.
#[derive(Clone, Debug, Deserialize)]
pub struct Jotted {
    pub ok: bool,
    #[serde(default)]
    pub path: SharedString,
    #[serde(default)]
    pub note: SharedString,
    pub now: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HandedState {
    Given,
    /// 사용자가 되돌렸다.
    Back,
    /// 그 뒤에 또 바뀌어 되돌릴 수 없다.
    Moved,
}

/// 보고 있는 일이 컨텍스트에서 바꾼 파일 (bridge/entities/context/span.ts의 `Handed`).
#[derive(Clone, Debug, Deserialize)]
pub struct Handed {
    pub path: SharedString,
    pub name: SharedString,
    pub how: How,
    pub text: SharedString,
    pub state: HandedState,
}

/// 다리가 앱에 보내는 한 줄.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Output {
    Scene(Box<Scene>),
    Desk(Works),
    News(News),
    Replied(Replied),
    Proposal(Proposal),
    Started(Started),
    Changes(Option<Changes>),
    Saved(Option<SharedString>),
    Moved(Moved),
    Task(Option<TaskNow>),
    /// 도는 태스크마다 지금 하는 일 한 줄
    Doing(HashMap<SharedString, SharedString>),
    Sheet(Arc<Sheet>),
    Page(Arc<Page>),
    Handed(Vec<Handed>),
    Folder(Papers),
    Note(Arc<Leaf>),
    Found(Found),
    Jotted(Jotted),
    Reading(Reading),
    Gathering(Gathering),
    Shelved(Shelved),
}

/// 프로젝트에 등록할 폴더와 그 준비 명령.
#[derive(Clone, Debug, Serialize)]
pub struct Member {
    pub path: SharedString,
    pub setup: SharedString,
}

/// 앱이 다리에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Language {
        #[serde(rename = "as")]
        language: Language,
    },
    Set { project: Option<SharedString>, name: &'static str, value: serde_json::Value },
    Width { width: f32 },
    Select { id: Option<SharedString> },
    Fold { id: SharedString },
    Height { key: SharedString, height: f32 },
    Open { key: SharedString },
    /// project와 folders가 비었으면 폴더 없이 맡긴다.
    Start { project: Option<SharedString>, folders: Vec<SharedString>, agent: SharedString, model: Option<SharedString>, text: String, files: Vec<SharedString>, apart: bool, review: bool, skills: Vec<SharedString>, web: bool, makes: Option<&'static str> },
    /// id가 없으면 새로 만든다.
    Project { id: Option<SharedString>, name: String, folders: Vec<Member> },
    Remove { id: SharedString },
    Move { key: SharedString, project: SharedString },
    /// title이 비었으면 원래 이름으로 되돌린다.
    Rename { key: SharedString, title: String },
    Archive { key: SharedString, on: bool },
    Erase { key: SharedString },
    /// 맞는 일만 보인다. 비었으면 모두 보인다.
    Find { text: String },
    /// 끝난 일이나 치워 둔 일까지 모두 펼치거나 다시 접는다.
    More { id: SharedString },
    Read { key: SharedString },
    Look { items: Vec<LookAt> },
    Gather,
    Write { home: SharedString, name: String, about: String, text: String },
    /// 마지막으로 읽은 스킬을 고치거나 지운다.
    Amend { key: SharedString, about: String, text: String },
    Scrap { key: SharedString },
    Save { key: SharedString, home: SharedString },
    Discard { key: SharedString },
    Pick { project: SharedString, name: SharedString, on: bool },
    Begin,
    Say { text: String, files: Vec<SharedString>, notes: Vec<Remark>, id: Option<SharedString> },
    /// taken: 먼저 하던 에이전트의 몫까지 가져온다.
    Join { agent: SharedString, text: String, files: Vec<SharedString>, taken: bool },
    Mend { ids: Vec<SharedString>, fix: bool },
    Resume,
    Stop,
    /// 따로 고친 것을 넣는다.
    Take { how: TakeHow },
    Propose,
    Publish { key: SharedString, title: String, body: String, draft: bool },
    /// 고친 폴더를 이 앱에서 연다.
    Launch { app: SharedString },
    Unfold { path: SharedString },
    /// 이 결과를 본다. 없으면 코드를 본다.
    See { path: Option<SharedString> },
    /// 폴더 없이 맡긴 일의 결과를 이 폴더에 저장한다. all: 중간 자료까지.
    Keep { to: String, all: bool },
    /// 결과 파일을 늘 여는 앱에서 연다.
    View { path: SharedString },
    /// 프로젝트의 컨텍스트 폴더를 보거나, 그만 본다.
    Context { id: Option<SharedString>, path: Option<SharedString> },
    Note { path: SharedString },
    Hunt { text: String },
    /// path가 없으면 새 노트다. was: 고치기 시작할 때의 글.
    Jot { path: Option<SharedString>, name: String, text: String, was: Option<String> },
    Drop { files: Vec<String>, under: SharedString },
    Toss { path: SharedString },
    /// 컨텍스트의 파일이나 폴더(None)를 다른 앱에서 연다.
    Outside { path: Option<SharedString> },
    /// 컨텍스트에서 바뀐 파일을 되돌리거나 다시 넣는다.
    Swap { path: SharedString },
    /// 보고 있는 일의 결과를 이 프로젝트의 컨텍스트에 넣는다.
    Share { project: SharedString, all: bool },
    Refresh,
    Reply { key: SharedString, kind: ReplyKind, text: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TakeHow {
    /// 내 폴더에 커밋하지 않은 수정으로
    Apply,
    /// 새 브랜치로
    Branch,
    /// 나도 고친 곳을 리드가 합치게 한다.
    Combine,
    /// 올린 풀 리퀘스트에 더한다.
    Extend,
}

/// 결과의 한 곳에 단 말 (bridge/features/results/changes.ts의 `Remark`). 코드면 줄(1부터 센다)이고 old는 바뀌기 전의 줄인가, 표면 칸, 글이면 고른 글이다.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Remark {
    pub path: SharedString,
    pub old: bool,
    pub line: Option<usize>,
    pub cell: Option<String>,
    pub quote: String,
    pub text: String,
}

/// 모아 볼 스킬. keep: 내용이 서로 다를 때 남길 자리.
#[derive(Clone, Debug, Serialize)]
pub struct LookAt {
    pub key: SharedString,
    pub keep: Option<SharedString>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReplyKind {
    Answer,
    Approve,
    Reject,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 다리가 실제로 만든 화면(scene.test.ts가 고쳐 쓴다)을 앱이 읽을 수 있는가.
    #[test]
    fn reads_the_scene_the_bridge_writes() {
        let scene: Scene = serde_json::from_str(include_str!("../bridge/features/map/scene.fixture.json")).unwrap();
        let map = scene.map.unwrap();
        let request = scene.request.unwrap();
        assert_eq!((request.action, request.take.is_some()), (Some(LeadAction::Stop), false));
        assert_eq!(map.cells.iter().filter(|cell| cell.ask.is_some()).count(), 1);
        assert_eq!(map.loose_asks().count(), 1);
        assert_eq!(scene.home.unwrap().name, "가게");
        let detail = map.detail.unwrap();
        assert!(detail.folds.iter().any(|fold| fold.said.is_some()) && detail.folds.iter().any(|fold| fold.rows.is_some()));
    }

    #[test]
    fn reads_what_the_bridge_says_about_projects() {
        assert!(matches!(serde_json::from_str(r#"{"saved":null}"#).unwrap(), Output::Saved(None)));
        let Output::Moved(moved) = serde_json::from_str(r#"{"moved":{"project":"p","name":"shop","missing":[{"path":"/dev/web","label":"web"}]}}"#).unwrap() else { panic!() };
        assert_eq!(moved.missing[0].label, "web");
        let sent = |command| serde_json::to_string(&command).unwrap();
        assert_eq!(sent(Command::Project { id: None, name: "shop".into(), folders: vec![Member { path: "/dev/api".into(), setup: "npm ci".into() }] }), r#"{"do":"project","id":null,"name":"shop","folders":[{"path":"/dev/api","setup":"npm ci"}]}"#);
        assert_eq!(sent(Command::Take { how: TakeHow::Combine }), r#"{"do":"take","how":"combine"}"#);
        assert_eq!(sent(Command::Keep { to: "/docs".into(), all: false }), r#"{"do":"keep","to":"/docs","all":false}"#);
        assert_eq!(sent(Command::Move { key: "k".into(), project: "p".into() }), r#"{"do":"move","key":"k","project":"p"}"#);
    }

    #[test]
    fn reads_the_task_the_bridge_writes() {
        let Output::Task(Some(task)) = serde_json::from_str(include_str!("../bridge/features/task/task.fixture.json")).unwrap() else { panic!() };
        let steps = task.views[0].steps.as_ref().unwrap();
        assert!(matches!(steps[0], StepShown::Said(_)));
        assert!(steps.iter().any(|step| matches!(step, StepShown::Did(doing) if doing.state == DoingState::Failed && doing.lines.iter().any(|line| line.look == Some(LogLook::Error)))));
        assert!(task.live && task.views[1].log.is_some());
        assert!(matches!(serde_json::from_str(r#"{"task":null}"#).unwrap(), Output::Task(None)));
        let Output::Doing(doing) = serde_json::from_str(r#"{"doing":{"cart":"Editing Cart.tsx"}}"#).unwrap() else { panic!() };
        assert_eq!(doing["cart"], "Editing Cart.tsx");
    }

    /// 설정 화면과 프로젝트 화면의 스킬도 같다 (skills.test.ts가 고쳐 쓴다).
    #[test]
    fn reads_the_skills_the_bridge_found() {
        #[derive(Deserialize)]
        struct Page {
            shelf: Shelf,
            gathering: Gathering,
            reading: Reading,
        }
        let Page { shelf, gathering, reading } = serde_json::from_str(include_str!("../bridge/features/skills/skills.fixture.json")).unwrap();
        assert_eq!((shelf.skills.len(), shelf.global().count(), shelf.homes.len()), (5, 3, 4));
        assert_eq!((gathering.ready, gathering.items[0].versions.len()), (1, 2));
        assert_eq!(reading.key, shelf.drafts[0].key);
        assert_eq!(shelf.skills.iter().map(|skill| skill.app.as_deref()).collect::<Vec<_>>(), [None, None, None, Some("claude"), None]);
        // 저장소의 스킬은 그 저장소에서만, 프로젝트의 것은 폴더가 없어도 고를 수 있다.
        let names = |project: Option<&str>, folder: Option<&str>| {
            let [project, folder] = [project, folder].map(|text| text.map(|text| SharedString::from(text.to_string())));
            shelf.usable(project.as_ref(), folder.as_ref()).iter().map(|skill| skill.name.to_string()).collect::<Vec<_>>()
        };
        assert_eq!(names(None, None), ["pdf", "note", "cut"]);
        assert_eq!(names(Some("p1"), None), ["brand", "pdf", "note", "cut"]);
        assert_eq!(names(Some("p1"), Some("/tmp/home/dev/web")), ["brand", "weave", "pdf", "note", "cut"]);
    }

    #[test]
    fn reads_the_changes_the_bridge_writes() {
        let lines: Vec<Output> = serde_json::from_str(include_str!("../bridge/features/results/changes.fixture.json")).unwrap();
        let [Output::Changes(Some(changes)), Output::Sheet(sheet)] = lines.as_slice() else { panic!() };
        assert_eq!(changes.files.iter().map(|file| file.how).collect::<Vec<_>>(), [How::Changed, How::Added, How::Renamed]);
        assert_eq!(changes.tasks.iter().map(|task| task.id.as_ref()).collect::<Vec<_>>(), ["count", ""]);
        assert_eq!((&changes.files[0].by, &changes.files[1].by), (&vec!["count".into()], &vec!["".into()]));
        assert_eq!(sheet.parts.iter().filter(|part| !matches!(part.kind, PartKind::Same | PartKind::Fold)).count(), 2);
        assert!(sheet.now.iter().flatten().any(|piece| piece.mark && piece.look.is_none()));
        assert!(matches!(serde_json::from_str(r#"{"changes":null}"#).unwrap(), Output::Changes(None)));
    }

    /// 전역과 프로젝트의 설정 (settings.test.ts가 고쳐 쓴다).
    #[test]
    fn reads_the_settings_the_bridge_merged() {
        let settings: AllSettings = serde_json::from_str(include_str!("../bridge/features/settings/settings.fixture.json")).unwrap();
        assert_eq!(settings.of(None), &Settings { apart: false, review: true, confirm: true });
        assert_eq!(settings.of(Some(&"shop".into())), &Settings { apart: true, review: true, confirm: false });
        assert_eq!(settings.of(Some(&"gone".into())), settings.of(None));
        assert_eq!((settings.chosen(&"shop".into(), "apart"), settings.chosen(&"shop".into(), "review")), (Some(true), None));
        let set = Command::Set { project: None, name: "apart", value: false.into() };
        assert_eq!(serde_json::to_string(&set).unwrap(), r#"{"do":"set","project":null,"name":"apart","value":false}"#);
    }

    /// 프로젝트 화면과 넘겨받은 파일 (context.test.ts가 고쳐 쓴다).
    #[test]
    fn reads_the_context_the_bridge_writes() {
        let lines: Vec<Output> = serde_json::from_str(include_str!("../bridge/features/context/context.fixture.json")).unwrap();
        let [Output::Folder(papers), Output::Note(leaf), Output::Found(found), Output::Jotted(jotted), Output::Handed(handed)] = lines.as_slice() else { panic!() };
        assert_eq!((papers.files[0].path.as_ref(), papers.folders.contains(&"memory".into())), ("AGENTS.md", true));
        let links = leaf.page.blocks.iter().flat_map(|block| &block.runs).filter_map(|run| Some((run.note.clone()?.to_string(), run.missing))).collect::<Vec<_>>();
        assert_eq!(links, [("memory/쿠폰 사용.md".to_string(), false), ("적립금".to_string(), true)]);
        assert!(leaf.text.is_some() && leaf.back[0].line.iter().any(|run| run.note.is_some()));
        assert!(found.hits.iter().any(|hit| hit.line.is_some()));
        assert!(!jotted.ok && jotted.now.is_some());
        assert_eq!((handed[0].how, handed[0].state), (How::Changed, HandedState::Given));
        let sent = |command| serde_json::to_string(&command).unwrap();
        assert_eq!(sent(Command::Jot { path: None, name: "a".into(), text: "b".into(), was: None }), r#"{"do":"jot","path":null,"name":"a","text":"b","was":null}"#);
        assert_eq!(sent(Command::Context { id: None, path: None }), r#"{"do":"context","id":null,"path":null}"#);
        assert_eq!(sent(Command::Share { project: "p".into(), all: false }), r#"{"do":"share","project":"p","all":false}"#);
    }

    #[test]
    fn reads_the_results_the_bridge_writes() {
        let lines: Vec<Output> = serde_json::from_str(include_str!("../bridge/features/results/results.fixture.json")).unwrap();
        let [Output::Page(doc), Output::Page(table), Output::Page(images), Output::Page(file)] = lines.as_slice() else { panic!() };
        let grid = doc.blocks.iter().find(|block| block.kind == BlockKind::Table).unwrap();
        assert_eq!((grid.rows.len(), grid.rows[1][1][0].text.as_ref(), grid.rows[1][1][0].code), (2, "$20", true));
        assert!(doc.blocks.iter().any(|block| block.picture.as_ref().is_some_and(|picture| picture.width == 3.)));
        assert_eq!(table.rows[1], ["A, B", r#"says "hi""#]);
        assert_eq!(images.pictures.iter().map(|shot| shot.picture.height).collect::<Vec<_>>(), [2., 20.]);
        assert_eq!(file.bytes, Some(5));
    }

    #[test]
    fn reads_the_paths_layout_ts_writes() {
        assert_eq!(
            parse_steps("M20,45 L208,45 C222,45 222,-7.5 236,-7.5 L244,1e-7"),
            Some(vec![
                Step::Move([20., 45.]),
                Step::Line([208., 45.]),
                Step::Curve([222., 45., 222., -7.5, 236., -7.5]),
                Step::Line([244., 1e-7]),
            ])
        );
        assert_eq!(parse_steps("L1,2"), None);
        assert_eq!(parse_steps("M1,2 C3,4"), None);
    }
}
