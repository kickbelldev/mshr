//! 글 쓰는 칸의 되돌리기. 고친 것을 한 걸음씩 쌓고, 이어서 쓴 한 낱말과 이어서 지운 것은 한 걸음으로 묶는다.
//! 한글처럼 조합하는 글자는 조합이 끝날 때까지 여러 번 바뀌어도 한 번 쓴 것으로 친다.

use std::ops::Range;

/// 어떻게 고쳤나. 이어진 걸음으로 묶을지를 정한다.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Edit {
    Typed,
    Erased,
    /// 조합 중인 글자를 바꾸거나 끝맺었다.
    Composed,
    /// 붙여 넣기처럼 그것만으로 한 걸음
    Whole,
}

struct Step {
    at: usize,
    old: String,
    new: String,
    /// 고치기 전에 고른 곳
    before: Range<usize>,
    edit: Edit,
}

/// 글을 이렇게 바꾸고 여기를 고른다.
#[derive(Debug, PartialEq)]
pub struct Change {
    pub range: Range<usize>,
    pub text: String,
    pub selection: Range<usize>,
}

#[derive(Default)]
pub struct History {
    done: Vec<Step>,
    undone: Vec<Step>,
    /// 다음에 고친 것을 마지막 걸음에 이을 수 있는가
    open: bool,
}

impl History {
    /// 커서를 옮기면 그다음에 쓴 것은 다른 걸음이다.
    pub fn seal(&mut self) {
        self.open = false;
    }

    /// text의 range를 new로 바꾸기 직전에 적는다.
    pub fn record(&mut self, text: &str, range: &Range<usize>, new: &str, selection: &Range<usize>, edit: Edit) {
        self.undone.clear();
        let open = self.open || edit == Edit::Composed;
        let joined = open && self.done.last_mut().is_some_and(|step| step.join(text, range, new, edit));
        if !joined {
            let edit = if edit == Edit::Composed { Edit::Typed } else { edit };
            self.done.push(Step { at: range.start, old: text[range.clone()].into(), new: new.into(), before: selection.clone(), edit });
        }
        self.open = edit != Edit::Whole;
    }

    pub fn undo(&mut self) -> Option<Change> {
        self.open = false;
        // 조합하다 그만두면 바뀐 것이 없는 걸음이 남는다.
        while let Some(step) = self.done.pop() {
            if step.old != step.new {
                let change = Change { range: step.at..step.at + step.new.len(), text: step.old.clone(), selection: step.before.clone() };
                self.undone.push(step);
                return Some(change);
            }
        }
        None
    }

    pub fn redo(&mut self) -> Option<Change> {
        self.open = false;
        let step = self.undone.pop()?;
        let end = step.at + step.new.len();
        let change = Change { range: step.at..step.at + step.old.len(), text: step.new.clone(), selection: end..end };
        self.done.push(step);
        Some(change)
    }
}

impl Step {
    fn join(&mut self, text: &str, range: &Range<usize>, new: &str, edit: Edit) -> bool {
        let end = self.at + self.new.len();
        match edit {
            Edit::Composed if self.at <= range.start && range.end <= end => self.new.replace_range(range.start - self.at..range.end - self.at, new),
            Edit::Typed if self.edit == Edit::Typed && *range == (end..end) && !(self.new.ends_with(char::is_whitespace) && new.starts_with(|c: char| !c.is_whitespace())) => self.new.push_str(new),
            // 앞으로 지우거나(⌫) 뒤로 지운다(⌦).
            Edit::Erased if self.edit == Edit::Erased && range.end == self.at => {
                self.old.insert_str(0, &text[range.clone()]);
                self.at = range.start;
            }
            Edit::Erased if self.edit == Edit::Erased && range.start == self.at => self.old.push_str(&text[range.clone()]),
            _ => return false,
        }
        true
    }
}
