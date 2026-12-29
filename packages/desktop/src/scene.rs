//! 다리(bridge/scene.ts)가 보내는 화면 한 장. 모양은 그쪽의 `Scene`과 짝이다.

use std::sync::Arc;

use gpui::SharedString;
use serde::{Deserialize, Serialize};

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
}

#[derive(Clone, Debug, Deserialize)]
pub struct Run {
    pub text: SharedString,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub code: bool,
    pub link: Option<SharedString>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Block {
    pub kind: BlockKind,
    pub runs: Vec<Run>,
    #[serde(default)]
    pub depth: usize,
    pub mark: Option<SharedString>,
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
    pub line: SharedString,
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
pub struct Sheet {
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
    pub folds: Vec<Sheet>,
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
    pub added: usize,
    pub removed: usize,
}

/// 고른 태스크가 하고 있는 일 (bridge/task.ts의 `TaskNow`).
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

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeadAction {
    Stop,
    Resume,
    Begin,
}

/// 사용자와 리드가 나눈 말 하나.
#[derive(Clone, Debug, Deserialize)]
pub struct Talk {
    pub mine: bool,
    pub text: Vec<Block>,
}

/// 앱에서 맡긴 요청과 그 일을 이끄는 에이전트.
#[derive(Clone, Debug, Deserialize)]
pub struct Request {
    pub key: SharedString,
    pub talk: Vec<Talk>,
    pub agent: Mark,
    pub line: SharedString,
    pub working: bool,
    pub failed: bool,
    pub action: Option<LeadAction>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Scene {
    pub title: SharedString,
    pub message: Option<SharedString>,
    pub caption: SharedString,
    pub request: Option<Request>,
    pub plan: SharedString,
    pub map: Option<Map>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Work {
    pub key: SharedString,
    pub title: SharedString,
    pub detail: SharedString,
    pub project: SharedString,
    /// 단계마다 나란한 작업들의 상태
    pub track: Vec<Vec<Tone>>,
    pub when: SharedString,
    pub tone: Tone,
    pub look: SharedString,
    pub icon: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Group {
    pub title: SharedString,
    pub works: Vec<Work>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Folder {
    pub path: SharedString,
    pub label: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Agent {
    pub name: SharedString,
    pub label: SharedString,
    pub logo: SharedString,
    pub ready: bool,
}

/// 왼쪽 목록과, 새 요청에서 고를 수 있는 것.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Works {
    pub groups: Vec<Group>,
    pub at: SharedString,
    pub folders: Vec<Folder>,
    pub agents: Vec<Agent>,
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

#[derive(Clone, Debug, Deserialize)]
pub struct Changed {
    pub path: SharedString,
    pub name: SharedString,
    pub dir: SharedString,
    pub from: Option<SharedString>,
    pub how: How,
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

/// 고른 파일의 전과 후 (bridge/diff.ts의 `Diff`).
#[derive(Clone, Debug, Deserialize)]
pub struct Shown {
    pub path: SharedString,
    pub old: Vec<Vec<Piece>>,
    pub now: Vec<Vec<Piece>>,
    pub parts: Vec<Part>,
    pub note: Option<SharedString>,
}

impl Shown {
    /// 바뀐 곳의 수
    pub fn changes(&self) -> usize {
        self.parts.iter().filter(|part| !matches!(part.kind, PartKind::Same | PartKind::Fold)).count()
    }
}

/// 보고 있는 일이 바꾼 코드 (bridge/changes.ts의 `Changes`).
#[derive(Clone, Debug, Deserialize)]
pub struct Changes {
    pub root: SharedString,
    pub added: usize,
    pub removed: usize,
    pub files: Vec<Changed>,
    pub shown: Arc<Shown>,
}

/// 다리가 앱에 보내는 한 줄.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Output {
    Scene(Box<Scene>),
    Desk(Works),
    Replied(Replied),
    Started(Started),
    Changes(Option<Changes>),
    Task(Option<TaskNow>),
}

/// 앱이 다리에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Width { width: f32 },
    Select { id: Option<SharedString> },
    Fold { id: SharedString },
    Height { key: SharedString, height: f32 },
    Open { key: SharedString },
    Start { cwd: SharedString, agent: SharedString, text: String, review: bool },
    Begin,
    Say { text: String, id: Option<SharedString> },
    Mend { id: SharedString, fix: bool },
    Resume,
    Stop,
    Read { path: SharedString },
    Refresh,
    Reply { key: SharedString, kind: ReplyKind, text: String },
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
        let scene: Scene = serde_json::from_str(include_str!("../bridge/scene.fixture.json")).unwrap();
        let map = scene.map.unwrap();
        assert_eq!(scene.request.unwrap().action, Some(LeadAction::Stop));
        assert_eq!(map.cells.iter().filter(|cell| cell.ask.is_some()).count(), 1);
        assert_eq!(map.loose_asks().count(), 1);
        let detail = map.detail.unwrap();
        assert!(detail.folds.iter().any(|fold| fold.said.is_some()) && detail.folds.iter().any(|fold| fold.rows.is_some()));
    }

    #[test]
    fn reads_the_task_the_bridge_writes() {
        let Output::Task(Some(task)) = serde_json::from_str(include_str!("../bridge/task.fixture.json")).unwrap() else { panic!() };
        let steps = task.views[0].steps.as_ref().unwrap();
        assert!(matches!(steps[0], StepShown::Said(_)));
        assert!(steps.iter().any(|step| matches!(step, StepShown::Did(doing) if doing.state == DoingState::Failed && doing.lines.iter().any(|line| line.look == Some(LogLook::Error)))));
        assert!(task.live && task.views[1].log.is_some());
        assert!(matches!(serde_json::from_str(r#"{"task":null}"#).unwrap(), Output::Task(None)));
    }

    #[test]
    fn reads_the_changes_the_bridge_writes() {
        let Output::Changes(Some(changes)) = serde_json::from_str(include_str!("../bridge/changes.fixture.json")).unwrap() else { panic!() };
        assert_eq!(changes.files.iter().map(|file| file.how).collect::<Vec<_>>(), [How::Changed, How::Added, How::Renamed]);
        assert_eq!(changes.shown.changes(), 2);
        assert!(changes.shown.now.iter().flatten().any(|piece| piece.mark && piece.look.is_none()));
        assert!(matches!(serde_json::from_str(r#"{"changes":null}"#).unwrap(), Output::Changes(None)));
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
