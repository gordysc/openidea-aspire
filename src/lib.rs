//! The running Aspire AppHost of the project, as a page: in a tool window, or
//! with more room in an editor tab.
//! The page (`web/`) draws; this reads the Aspire CLI and tells it what changed.

mod cli;
pub mod model;
mod session;

use openidea_plugin::views::{View, ViewEvent, Viewport, Views, WebTab};
use openidea_plugin::{Error, Event, Invocation, NotificationLevel, Plugin, Project, host, register_plugin};
use serde::Deserialize;
use serde_json::{Value, json};
use session::{Client, Session};
use std::collections::BTreeMap;

pub const VIEW: &str = "resources";
pub const TAB: &str = "dashboard";
const TAB_KEY: &str = "main";
/// How often a running action is looked at when the page is hidden.
const ACTION_TICK_MS: u32 = 1000;

/// What the page asks for.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    /// It loaded: send everything.
    Ready,
    /// It is visible: send what's new.
    Poll,
    Console {
        name: Option<String>,
    },
    Run {
        name: String,
        command: String,
    },
    Open {
        url: String,
    },
    /// Aspire's own dashboard, in the browser.
    Dashboard,
    /// This page, in an editor tab.
    Tab,
    /// Its selection and layout, to restore after a reload.
    Ui {
        state: Value,
    },
}

#[derive(Default)]
pub struct Aspire {
    /// By project root.
    sessions: BTreeMap<String, Session>,
}

fn open(ctx: &Invocation) -> Result<(Project, String), Error> {
    let project = ctx.project().ok_or("open a project first")?;
    let root = project.root()?;
    Ok((project, root))
}

/// One timer per project (FNV-1a of its root: ids are short).
fn timer_id(root: &str) -> String {
    let hash = root.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3));
    format!("action-{hash:016x}")
}

fn post(client: &Client, message: &Value) -> Result<(), Error> {
    match client {
        Client::Panel => host::post_view_message(VIEW, &message.to_string()),
        Client::Tab(key) => host::post_tab_message(TAB, key, &message.to_string()),
    }
}

impl Aspire {
    fn answer(&mut self, request: Request, from: &Client, ctx: &Invocation) -> Result<(), Error> {
        let (project, root) = open(ctx)?;
        let session = self.sessions.entry(root.clone()).or_default();
        match request {
            Request::Ready => {
                session.page_loaded(from.clone());
                if let Some(ui) = &session.ui {
                    post(from, &json!({"op": "ui", "state": ui}))?;
                }
                post(from, &session.state())
            }
            Request::Poll if session.serves(from) => {
                session.read(&project, &root).iter().try_for_each(|m| post(from, m))
            }
            // It answers with `ready`.
            Request::Poll if session.abandoned() => post(from, &json!({"op": "reload"})),
            Request::Poll => post(from, &json!({"op": "elsewhere"})),
            Request::Console { name } => {
                session.show_console(name.as_deref());
                Ok(())
            }
            Request::Run { name, command } => {
                session.run(&name, &command, &project)?;
                host::schedule(&timer_id(&root), ACTION_TICK_MS)?;
                post(from, &session.state())
            }
            Request::Open { url } => host::open_url(&url),
            Request::Dashboard => {
                let url = session.app_host.as_ref().and_then(|h| h.dashboard_url.as_deref());
                host::open_url(url.ok_or("no AppHost with a dashboard is running")?)
            }
            Request::Tab => {
                let mut tab = WebTab::new(TAB, TAB_KEY, "Aspire");
                tab.icon = Some("icons/aspire.svg".into());
                host::open_web_tab(&tab)
            }
            Request::Ui { state } => {
                session.ui = Some(state);
                Ok(())
            }
        }
    }
}

impl Plugin for Aspire {
    fn run_command(&mut self, id: &str, ctx: &Invocation, _arg: Option<&str>) -> Result<Option<String>, Error> {
        match id {
            "open" => self.answer(Request::Tab, &Client::Panel, ctx)?,
            "show" => host::reveal_view(VIEW)?,
            "dashboard" => self.answer(Request::Dashboard, &Client::Panel, ctx)?,
            _ => return Err(Error::NotFound(format!("command {id}"))),
        }
        Ok(None)
    }

    /// Actions end, and can fail, while the page is hidden.
    fn handle_events(&mut self, events: &[Event], ctx: &Invocation) {
        if !events.iter().any(|e| matches!(e, Event::Timer(id) if id.starts_with("action-"))) {
            return;
        }
        let Ok((_, root)) = open(ctx) else { return };
        let Some(session) = self.sessions.get_mut(&root) else {
            return;
        };
        if session.finish_actions()
            && let Some(client) = &session.client
        {
            // A hidden page asks for everything once it is shown again.
            let _ = post(client, &session.state());
        }
        if session.busy() {
            let _ = host::schedule(&timer_id(&root), ACTION_TICK_MS);
        }
    }
}

impl Views for Aspire {
    /// Never asked for: the view is a page.
    fn render(&mut self, _view: &str, _viewport: Option<Viewport>, _ctx: &Invocation) -> Result<View, Error> {
        Ok(View::message(""))
    }

    fn handle(&mut self, view: &str, event: ViewEvent, ctx: &Invocation) -> Result<(), Error> {
        if let Some(key) = event.tab_closed() {
            let client = Client::Tab(key);
            for session in self.sessions.values_mut().filter(|s| s.client.as_ref() == Some(&client)) {
                session.client = None;
            }
            return Ok(());
        }
        let (from, text) = match (event.tab_message(), event) {
            (Some(m), _) => (Client::Tab(m.key), m.text),
            (None, ViewEvent::Message(text)) if view == VIEW => (Client::Panel, text),
            (None, ViewEvent::Message(_)) => return Err(Error::NotFound(view.into())),
            _ => return Ok(()),
        };
        let request: Request = serde_json::from_str(&text).map_err(|e| Error::Invalid(e.to_string()))?;
        let asked = matches!(request, Request::Run { .. } | Request::Open { .. } | Request::Dashboard | Request::Tab);
        match self.answer(request, &from, ctx) {
            // The user clicked something: say why nothing happened.
            Err(e) if asked => {
                host::notify(NotificationLevel::Warning, "Aspire", &e.to_string());
                Ok(())
            }
            result => result,
        }
    }
}

register_plugin!(Aspire, views);

#[cfg(test)]
mod tests;
