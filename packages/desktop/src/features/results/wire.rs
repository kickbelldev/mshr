//! 백본의 같은 기능(bridge/features/results/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::{
    bridge::Sent,
    lib::wire::{How, Kind, PartKind, Token},
};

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

#[derive(Clone, Debug, Deserialize)]
pub struct Piece {
    pub text: SharedString,
    pub look: Option<Token>,
    /// 바뀐 줄 안에서 바뀐 단어
    #[serde(default)]
    pub mark: bool,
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

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Unfold { path: SharedString },
    /// 이 결과를 본다. 없으면 코드를 본다.
    See { path: Option<SharedString> },
    /// 폴더 없이 맡긴 일의 결과를 이 폴더에 저장한다. all: 중간 자료까지.
    Keep { to: String, all: bool },
    /// 결과 파일을 늘 여는 앱에서 연다.
    View { path: SharedString },
    /// 글에서 누른, 파일로 가는 링크를 따라간다.
    Follow { file: SharedString },
    /// 보고 있는 일의 결과를 이 프로젝트의 컨텍스트에 넣는다.
    Share { project: SharedString, all: bool },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{lib::wire::BlockKind, wire::Output};

    #[test]
    fn reads_the_changes_the_bridge_writes() {
        let lines: Vec<Output> = serde_json::from_str(include_str!("../../../bridge/features/results/changes.fixture.json")).unwrap();
        let [Output::Changes(Some(changes)), Output::Sheet(sheet)] = lines.as_slice() else { panic!() };
        assert_eq!(changes.files.iter().map(|file| file.how).collect::<Vec<_>>(), [How::Changed, How::Added, How::Renamed]);
        assert_eq!(changes.tasks.iter().map(|task| task.id.as_ref()).collect::<Vec<_>>(), ["count", ""]);
        assert_eq!((&changes.files[0].by, &changes.files[1].by), (&vec!["count".into()], &vec!["".into()]));
        assert_eq!(sheet.parts.iter().filter(|part| !matches!(part.kind, PartKind::Same | PartKind::Fold)).count(), 2);
        assert!(sheet.now.iter().flatten().any(|piece| piece.mark && piece.look.is_none()));
        assert!(matches!(serde_json::from_str(r#"{"changes":null}"#).unwrap(), Output::Changes(None)));
    }

    #[test]
    fn reads_the_results_the_bridge_writes() {
        let lines: Vec<Output> = serde_json::from_str(include_str!("../../../bridge/features/results/results.fixture.json")).unwrap();
        let [Output::Page(doc), Output::Page(table), Output::Page(images), Output::Page(file)] = lines.as_slice() else { panic!() };
        let grid = doc.blocks.iter().find(|block| block.kind == BlockKind::Table).unwrap();
        assert_eq!((grid.rows.len(), grid.rows[1][1][0].text.as_ref(), grid.rows[1][1][0].code), (2, "$20", true));
        assert!(doc.blocks.iter().any(|block| block.picture.as_ref().is_some_and(|picture| picture.width == 3.)));
        assert_eq!(table.rows[1], ["A, B", r#"says "hi""#]);
        assert_eq!(table.links.iter().map(|link| (link.row, link.column, link.to.as_ref())).collect::<Vec<_>>(), [(2, 1, "https://example.com/c")]);
        assert!(doc.blocks.iter().flat_map(|block| &block.runs).any(|run| run.file.as_deref() == Some("file:///work/notes/prices.csv")));
        assert_eq!(images.pictures.iter().map(|shot| shot.picture.height).collect::<Vec<_>>(), [2., 20.]);
        assert_eq!(file.bytes, Some(5));
    }
    #[test]
    fn says_where_to_put_the_results() {
        let sent = |command| serde_json::to_string(&command).unwrap();
        assert_eq!(sent(Command::Keep { to: "/docs".into(), all: false }), r#"{"do":"keep","to":"/docs","all":false}"#);
        assert_eq!(sent(Command::Share { project: "p".into(), all: false }), r#"{"do":"share","project":"p","all":false}"#);
    }
}
