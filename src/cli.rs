//! A running `aspire` process. Tests script what it prints ([`fake`]).

use openidea_plugin::host::{self, Chunk, Command};
use openidea_plugin::{Error, Project};

pub const PROGRAM: &str = "aspire";

pub struct Process {
    child: host::Child,
    #[cfg(test)]
    id: usize,
}

pub fn start(args: &[String], project: &Project) -> Result<Process, Error> {
    let child = host::start_stream(&Command::new(PROGRAM).args(args), Some(project), None)?;
    Ok(Process {
        child,
        #[cfg(test)]
        id: fake::started(args),
    })
}

impl Process {
    /// What it printed since the last call, and its exit code once it ended.
    pub fn poll(&self) -> Result<Chunk, Error> {
        let chunk = self.child.poll(1 << 20)?;
        #[cfg(test)]
        let chunk = {
            let _ = chunk;
            fake::poll(self.id)
        };
        Ok(chunk)
    }
}

#[cfg(test)]
pub mod fake {
    use super::Chunk;
    use std::cell::RefCell;

    thread_local!(static STARTED: RefCell<Vec<(Vec<String>, Chunk)>> = const { RefCell::new(Vec::new()) });

    pub fn started(args: &[String]) -> usize {
        STARTED.with_borrow_mut(|s| {
            s.push((args.to_vec(), Chunk::default()));
            s.len() - 1
        })
    }

    pub fn poll(id: usize) -> Chunk {
        STARTED.with_borrow_mut(|s| {
            let chunk = &mut s[id].1;
            let status = chunk.status;
            Chunk { status, ..std::mem::take(chunk) }
        })
    }

    /// Every start so far, oldest first.
    pub fn calls(command: &str) -> Vec<Vec<String>> {
        STARTED.with_borrow(|s| s.iter().map(|(a, _)| a.clone()).filter(|a| a[0] == command).collect())
    }

    /// The latest `aspire <command>`, which may name arguments too, prints this.
    pub fn print(command: &str, stdout: &str) {
        latest(command, |c| c.stdout.push_str(stdout));
    }

    /// The latest `aspire <command>` ends.
    pub fn end(command: &str, status: i32, stderr: &str) {
        latest(command, |c| {
            c.stderr.push_str(stderr);
            c.status = Some(status);
        });
    }

    fn latest(command: &str, f: impl FnOnce(&mut Chunk)) {
        STARTED.with_borrow_mut(|s| {
            let found = s.iter_mut().rev().find(|(a, _)| command.split(' ').all(|word| a.iter().any(|x| x == word)));
            f(&mut found.unwrap_or_else(|| panic!("aspire {command} was not started")).1);
        });
    }
}
