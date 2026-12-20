//! One open project: the Aspire CLI's `--follow` streams, read when the page
//! asks, and what the page is told about them.

use crate::cli::{self, Process};
use crate::model::{AppHost, Lines, Resource, Snapshot, error_line, strip_ansi};
use openidea_plugin::{Error, NotificationLevel, Project, host};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// Reads (the page asks about four times a second) before a stream that ended
/// is started again.
const RETRY_READS: u32 = 20;
/// Reads another page asks for before it is served instead.
const ABANDONED_READS: u32 = 8;

/// Arguments every call ends with.
fn cli_args(args: &[&str], app_host: Option<&AppHost>) -> Vec<String> {
    let mut all: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
    if let Some(h) = app_host {
        all.extend(["--apphost".to_owned(), h.app_host_path.clone()]);
    }
    all.extend(["--nologo".to_owned(), "--non-interactive".to_owned()]);
    all
}

#[derive(Default)]
struct Stream {
    child: Option<Process>,
    lines: Lines,
    stderr: String,
    wait: u32,
    /// Nothing was read since it started: what it prints replaces the old.
    fresh: bool,
}

#[derive(Default)]
struct Read {
    lines: Vec<String>,
    /// Set when it ended: what it said on stderr.
    ended: Option<Option<String>>,
}

impl Stream {
    /// Starts the stream unless it runs or waits to be tried again.
    fn ensure(&mut self, args: &[String], project: &Project) -> Result<(), Error> {
        if self.child.is_some() {
            return Ok(());
        }
        if self.wait > 0 {
            self.wait -= 1;
            return Ok(());
        }
        self.wait = RETRY_READS;
        self.child = Some(cli::start(args, project)?);
        self.lines = Lines::default();
        self.stderr.clear();
        self.fresh = true;
        Ok(())
    }

    fn read(&mut self) -> Read {
        let mut read = Read::default();
        let Some(child) = &self.child else {
            return read;
        };
        // Bounded, so that a chatty stream can't use up the call's time.
        for _ in 0..4 {
            match child.poll() {
                Ok(chunk) => {
                    read.lines.extend(self.lines.push(&chunk.stdout));
                    self.stderr.push_str(&chunk.stderr);
                    if chunk.status.is_some() {
                        read.ended = Some(error_line(&self.stderr));
                        break;
                    }
                    if chunk.stdout.is_empty() {
                        break;
                    }
                }
                Err(e) => {
                    read.ended = Some(Some(e.to_string()));
                    break;
                }
            }
        }
        if read.ended.is_some() {
            self.child = None;
            self.wait = RETRY_READS;
        }
        read
    }
}

struct Action {
    resource: String,
    label: String,
    command: String,
    child: Process,
    stderr: String,
}

/// Where the page is shown.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Client {
    Panel,
    /// An editor tab, by its key.
    Tab(String),
}

/// What the console page follows.
#[derive(Clone, PartialEq, Eq)]
enum Console {
    All,
    Of(String),
}

#[derive(Default)]
pub struct Session {
    hosts: Stream,
    details: Stream,
    console: Stream,
    structured: Stream,
    times: Stream,
    spans: Stream,
    console_of: Option<Console>,
    /// The streams can be read once, so one page at a time is served.
    pub client: Option<Client>,
    /// Reads other pages asked for since `client` last did.
    missed: u32,
    /// A snapshot arrived: no AppHost now means that none runs.
    looked: bool,
    pub app_host: Option<AppHost>,
    other_hosts: usize,
    pub resources: BTreeMap<String, Resource>,
    error: Option<String>,
    actions: Vec<Action>,
    /// What the page had selected, to put back when it reloads.
    pub ui: Option<Value>,
}

impl Session {
    /// The page (re)loaded and knows nothing: the log streams start over.
    pub fn page_loaded(&mut self, client: Client) {
        self.client = Some(client);
        self.missed = 0;
        self.console_of = None;
        self.restart_logs();
    }

    fn restart_logs(&mut self) {
        self.console = Stream::default();
        self.structured = Stream::default();
        self.times = Stream::default();
        self.spans = Stream::default();
    }

    /// Whether `client` is the page being served.
    pub fn serves(&mut self, client: &Client) -> bool {
        let serves = self.client.as_ref() == Some(client);
        self.missed = if serves { 0 } else { self.missed + 1 };
        serves
    }

    /// The page being served was closed, or is hidden and stopped asking.
    pub fn abandoned(&self) -> bool {
        self.client.is_none() || self.missed > ABANDONED_READS
    }

    /// Reads what's new; the messages to send to the page.
    pub fn read(&mut self, project: &Project, root: &str) -> Vec<Value> {
        let mut out = Vec::new();
        let mut changed = self.follow_hosts(project, root);
        changed |= self.follow_resources(project);
        changed |= self.finish_actions();
        if changed {
            out.push(self.state());
        }
        self.follow_console(project, &mut out);
        self.follow_structured(project, &mut out);
        self.follow_times(project, &mut out);
        self.follow_spans(project, &mut out);
        out
    }

    pub fn state(&self) -> Value {
        let phase = if !self.resources.is_empty() {
            "ready"
        } else if self.error.is_some() {
            "error"
        } else if self.app_host.is_some() {
            "loading"
        } else if self.looked {
            "none"
        } else {
            "looking"
        };
        json!({
            "op": "state",
            "phase": phase,
            "message": self.error,
            "host": self.app_host.as_ref().map(AppHost::name),
            "dashboard": self.app_host.as_ref().is_some_and(|h| h.dashboard_url.is_some()),
            "otherHosts": self.other_hosts,
            "resources": self.resources.values().map(|r| self.describe(r)).collect::<Vec<_>>(),
        })
    }

    /// Parameters are named, never valued; no environment variables at all.
    fn describe(&self, r: &Resource) -> Value {
        const COMMANDS: [&str; 4] = ["start", "stop", "restart", "rebuild"];
        json!({
            "name": r.name,
            "label": r.label(),
            "type": r.resource_type_display_name.as_deref().unwrap_or(&r.resource_type),
            "group": r.group(),
            "state": r.state,
            "style": r.state_style,
            "health": r.health_status,
            "started": r.start_timestamp,
            "stopped": r.stop_timestamp,
            "exit": r.exit_code,
            "props": r.properties,
            "urls": r.urls.iter().map(|u| json!({"name": u.name, "label": u.label(), "url": u.url, "web": u.is_web(), "internal": u.is_internal})).collect::<Vec<_>>(),
            "can": COMMANDS.iter().filter(|c| r.can(c)).collect::<Vec<_>>(),
            "waits": r.related("WaitFor"),
            "uses": r.related("Reference"),
            "parents": r.related("Parent"),
            "checks": r.health_reports.iter().map(|(name, h)| {
                json!({"name": name, "status": h.status, "description": h.description})
            }).collect::<Vec<_>>(),
            "pending": self.actions.iter().find(|a| a.resource == r.name).map(|a| &a.command),
        })
    }

    fn fail(&mut self, message: String) -> bool {
        let changed = self.error.as_ref() != Some(&message);
        self.error = Some(message);
        changed
    }

    fn follow_hosts(&mut self, project: &Project, root: &str) -> bool {
        let args = cli_args(&["ps", "--follow", "--format", "Json", "--output", "Snapshot"], None);
        if let Err(e) = self.hosts.ensure(&args, project) {
            return self.fail(explain(&e));
        }
        let read = self.hosts.read();
        // Every line is the whole picture: only the last one counts.
        if let Some(snapshot) = read.lines.iter().rev().find_map(|l| serde_json::from_str::<Snapshot>(l).ok()) {
            self.set_hosts(snapshot.under(root))
        } else if let Some(message) = read.ended {
            // Without a snapshot the AppHost may be gone: don't show old states as live.
            self.set_hosts(Vec::new());
            self.looked = false;
            self.fail(message.unwrap_or_else(|| "aspire ps ended unexpectedly".into()));
            true
        } else {
            false
        }
    }

    fn set_hosts(&mut self, hosts: Vec<AppHost>) -> bool {
        let first = !std::mem::replace(&mut self.looked, true);
        let had_error = self.error.take().is_some();
        let others = hosts.len().saturating_sub(1);
        let host = hosts.into_iter().next();
        let same = match (&self.app_host, &host) {
            (Some(a), Some(b)) => a.same_run(b),
            (None, None) => true,
            _ => false,
        };
        if !same {
            self.details = Stream::default();
            self.restart_logs();
            self.console_of = None;
            self.resources.clear();
        }
        self.app_host = host;
        let counted = std::mem::replace(&mut self.other_hosts, others) != others;
        first || had_error || !same || counted
    }

    fn follow_resources(&mut self, project: &Project) -> bool {
        let Some(app_host) = &self.app_host else {
            return false;
        };
        let args = cli_args(&["describe", "--follow", "--format", "Json"], Some(app_host));
        if let Err(e) = self.details.ensure(&args, project) {
            return self.fail(explain(&e));
        }
        let read = self.details.read();
        let mut changed = false;
        for resource in read.lines.iter().filter_map(|l| serde_json::from_str::<Resource>(l).ok()) {
            if std::mem::take(&mut self.details.fresh) {
                self.resources.clear();
                changed = true;
            }
            changed |= self.resources.get(&resource.name) != Some(&resource);
            self.resources.insert(resource.name.clone(), resource);
        }
        if let Some(Some(message)) = read.ended
            && self.resources.is_empty()
        {
            changed |= self.fail(message);
        }
        changed
    }

    /// Shows another console: of a resource, of `*` all, or none.
    pub fn show_console(&mut self, resource: Option<&str>) {
        self.console = Stream::default();
        self.console_of = resource.map(|name| match name {
            "*" => Console::All,
            name => Console::Of(name.to_owned()),
        });
    }

    fn follow_console(&mut self, project: &Project, out: &mut Vec<Value>) {
        let mut args = vec!["logs"];
        let name = match &self.console_of {
            Some(Console::All) if !self.resources.is_empty() => "*".to_owned(),
            Some(Console::Of(name)) if self.resources.get(name).is_some_and(Resource::has_logs) => name.clone(),
            _ => return,
        };
        if name != "*" {
            args.push(&name);
        }
        args.extend(["--follow", "--tail", "1000", "--timestamps", "--format", "Json"]);
        if let Err(e) = self.console.ensure(&cli_args(&args, self.app_host.as_ref()), project) {
            out.push(json!({"op": "console", "name": name, "error": explain(&e)}));
            self.console_of = None;
            return;
        }
        let lines: Vec<Value> = self
            .console
            .read()
            .lines
            .iter()
            .flat_map(|l| objects(l))
            .map(|l| {
                json!({"time": l["timestamp"], "text": l["content"], "error": l["isError"] == true, "resource": l["resourceName"]})
            })
            .collect();
        if !lines.is_empty() {
            let reset = std::mem::take(&mut self.console.fresh);
            out.push(json!({"op": "console", "name": name, "reset": reset, "lines": lines}));
        }
    }

    /// What a telemetry stream printed, and whether it replaces what came before.
    fn telemetry(
        &mut self,
        which: fn(&mut Self) -> &mut Stream,
        args: &[&str],
        project: &Project,
    ) -> (Vec<String>, bool) {
        if self.resources.is_empty() {
            return Default::default();
        }
        let args = cli_args(args, self.app_host.as_ref());
        let stream = which(self);
        // Without it the rest still works: it is tried again later.
        if stream.ensure(&args, project).is_err() {
            return Default::default();
        }
        let lines = stream.read().lines;
        let reset = !lines.is_empty() && std::mem::take(&mut stream.fresh);
        (lines, reset)
    }

    /// One stream for all resources: it also counts their errors.
    fn follow_structured(&mut self, project: &Project, out: &mut Vec<Value>) {
        let args = ["otel", "logs", "--follow", "--limit", "1000", "--format", "Json"];
        let (lines, reset) = self.telemetry(|s| &mut s.structured, &args, project);
        let items: Vec<Value> = lines
            .iter()
            .flat_map(|l| objects(l))
            .filter(|l| l["message"].is_string())
            .map(|l| {
                let attribute = |name: &str| l["attributes"][name].as_str();
                json!({
                    "id": l["logId"],
                    "severity": l["severity"],
                    "resource": l["resourceName"],
                    "source": l["source"],
                    "text": l["message"],
                    "trace": l["traceId"],
                    "exception": attribute("exception.stacktrace").or_else(|| attribute("exception.message")),
                })
            })
            .collect();
        if !items.is_empty() {
            out.push(json!({"op": "structured", "reset": reset, "items": items}));
        }
    }

    /// The JSON of a log has no time, but its line in the table does. The page
    /// puts the two together by resource and message.
    fn follow_times(&mut self, project: &Project, out: &mut Vec<Value>) {
        let args = ["otel", "logs", "--follow", "--limit", "1000", "--format", "Table"];
        let (lines, reset) = self.telemetry(|s| &mut s.times, &args, project);
        let items: Vec<Value> = lines
            .iter()
            .filter_map(|l| {
                let line = strip_ansi(l);
                let (time, rest) = line.split_once(' ')?;
                let (_level, rest) = rest.trim_start().split_once(' ')?;
                is_time(time).then(|| json!([time, rest.trim()]))
            })
            .collect();
        if !items.is_empty() {
            out.push(json!({"op": "times", "reset": reset, "items": items}));
        }
    }

    /// Requests, traces and their failures are all made of spans.
    fn follow_spans(&mut self, project: &Project, out: &mut Vec<Value>) {
        let args = ["otel", "spans", "--follow", "--limit", "2000", "--format", "Json"];
        let (lines, reset) = self.telemetry(|s| &mut s.spans, &args, project);
        let items: Vec<Value> =
            lines.iter().flat_map(|l| objects(l)).filter(|s| s["spanId"].is_string()).map(|s| span(&s)).collect();
        if !items.is_empty() {
            out.push(json!({"op": "spans", "reset": reset, "items": items}));
        }
    }

    pub fn run(&mut self, resource: &str, command: &str, project: &Project) -> Result<(), Error> {
        let app_host = self.app_host.as_ref().ok_or("no AppHost of this project is running")?;
        let r = self.resources.get(resource).ok_or("that resource is gone")?;
        if self.actions.iter().any(|a| a.resource == resource) {
            return Err(format!("{} is busy: wait for the last action to finish", r.label()).into());
        }
        if !matches!(command, "start" | "stop" | "restart" | "rebuild") || !r.can(command) {
            return Err(format!("can't {command} {}: it is {}", r.label(), r.status()).into());
        }
        let label = r.label().to_owned();
        let child = cli::start(&cli_args(&["resource", resource, command], Some(app_host)), project)?;
        self.actions.push(Action {
            resource: resource.into(),
            label,
            command: command.into(),
            child,
            stderr: String::new(),
        });
        Ok(())
    }

    pub fn busy(&self) -> bool {
        !self.actions.is_empty()
    }

    /// Says what failed; true when an action ended.
    pub fn finish_actions(&mut self) -> bool {
        let before = self.actions.len();
        self.actions.retain_mut(|a| {
            let failure = match a.child.poll() {
                Ok(chunk) => {
                    a.stderr.push_str(&chunk.stderr);
                    match chunk.status {
                        None => return true,
                        Some(0) => return false,
                        Some(code) => {
                            error_line(&a.stderr).unwrap_or_else(|| format!("aspire exited with code {code}"))
                        }
                    }
                }
                Err(e) => e.to_string(),
            };
            host::notify(NotificationLevel::Error, &format!("Couldn't {} {}", a.command, a.label), &failure);
            false
        });
        self.actions.len() != before
    }
}

/// The JSON objects of `text`: one, or an array of them.
fn objects(text: &str) -> Vec<Value> {
    match serde_json::from_str(text) {
        Ok(Value::Array(items)) => items,
        Ok(item @ Value::Object(_)) => vec![item],
        _ => Vec::new(),
    }
}

/// `09:42:04.305`
fn is_time(text: &str) -> bool {
    text.len() >= 8 && text.bytes().all(|b| b.is_ascii_digit() || b == b':' || b == b'.') && text.contains(':')
}

/// A span without its attributes, which can hold request data.
fn span(s: &Value) -> Value {
    json!({
        "trace": s["traceId"], "id": s["spanId"], "parent": s["parentSpanId"], "name": s["name"], "kind": s["kind"],
        "source": s["source"], "destination": s["destination"], "ms": s["durationMs"],
        "time": s["timestamp"], "error": s["status"] == "Error", "message": s["statusMessage"],
    })
}

fn explain(e: &Error) -> String {
    match e {
        Error::Denied(_) => "Allow this plugin to run aspire in Settings › Plugins › Aspire Resources.".into(),
        e => format!("Can't run the Aspire CLI: {e}"),
    }
}
