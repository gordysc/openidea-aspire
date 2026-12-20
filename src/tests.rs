use super::*;
use crate::cli::fake;
use openidea_plugin::mock::MockHost;

const HOST: &str = "/project/src/AppHost/Shop.AppHost.csproj";

/// The sanitized output of a real AppHost, as the `--follow` stream prints it.
fn stream() -> String {
    let all: Value = serde_json::from_str(include_str!("../tests/data/describe.json")).unwrap();
    all["resources"].as_array().unwrap().iter().map(|r| format!("{r}\n")).collect()
}

fn snapshot(hosts: &[&str]) -> String {
    let hosts: Vec<_> = hosts
        .iter()
        .map(|h| json!({"appHostPath": h, "appHostPid": 7, "dashboardUrl": "http://localhost:1/login?t=tok"}))
        .collect();
    format!("{}\n", json!({"version": 1, "type": "snapshot", "appHosts": hosts}))
}

struct World {
    host: MockHost,
    plugin: Aspire,
}

impl World {
    /// The page loaded; `aspire ps` runs and has printed nothing yet.
    fn new() -> Self {
        let host = MockHost::install().with_capabilities(&["project.read", "process:aspire"]);
        let mut w = Self { host, plugin: Aspire::default() };
        w.ask(json!({"op": "ready"}));
        assert_eq!(w.state()["phase"], "looking");
        w.poll(1);
        w
    }

    fn running() -> Self {
        let mut w = Self::new();
        w.app_host_runs();
        w
    }

    fn app_host_runs(&mut self) {
        fake::print("ps", &snapshot(&[HOST]));
        self.poll(1);
        fake::print("describe", &stream());
        self.poll(1);
    }

    fn ask(&mut self, request: Value) {
        self.plugin.handle(VIEW, ViewEvent::Message(request.to_string()), &self.host.invocation()).unwrap();
    }

    fn poll(&mut self, times: usize) {
        (0..times).for_each(|_| self.ask(json!({"op": "poll"})));
    }

    fn sent(&self, op: &str) -> Vec<Value> {
        let all = self.host.view_messages().into_iter().map(|(_, m)| serde_json::from_str::<Value>(&m).unwrap());
        all.filter(|m| m["op"] == op).collect()
    }

    fn state(&self) -> Value {
        self.sent("state").pop().unwrap()
    }

    fn resource(&self, label: &str) -> Value {
        let state = self.state();
        state["resources"].as_array().unwrap().iter().find(|r| r["label"] == label).unwrap().clone()
    }
}

#[test]
fn describes_resources_and_what_they_depend_on() {
    let w = World::running();
    let state = w.state();
    assert_eq!(
        (&state["phase"], &state["host"], &state["dashboard"]),
        (&json!("ready"), &json!("Shop.AppHost"), &json!(true))
    );
    assert_eq!(state["resources"].as_array().unwrap().len(), 19);
    let api = w.resource("API");
    assert_eq!(api["group"], "project");
    assert_eq!(api["can"], json!(["stop", "restart", "rebuild"]));
    assert_eq!(api["waits"].as_array().unwrap().len(), 4);
    assert_eq!(w.resource("Database")["parents"], json!(["shop-postgres"]));
    assert_eq!(w.resource("RustFS")["uses"], json!(["rustfs-access-key"]), "a reference to itself says nothing");
}

#[test]
fn notices_an_app_host_starting_and_stopping() {
    let mut w = World::new();
    fake::print("ps", &snapshot(&["/elsewhere/Other.csproj"]));
    w.poll(1);
    assert_eq!(w.state()["phase"], "none");
    assert!(fake::calls("describe").is_empty(), "another project's AppHost is not ours to show");
    w.app_host_runs();
    assert_eq!(w.state()["phase"], "ready");
    fake::print("ps", &snapshot(&[]));
    w.poll(1);
    assert_eq!((&w.state()["phase"], &w.state()["resources"]), (&json!("none"), &json!([])));
}

#[test]
fn sends_changes_only() {
    let mut w = World::running();
    let sent = w.host.view_messages().len();
    w.poll(3);
    fake::print("ps", &snapshot(&[HOST]));
    fake::print("describe", &stream());
    w.poll(1);
    assert_eq!(w.host.view_messages().len(), sent, "nothing new was said");
    fake::print(
        "describe",
        "{\"name\":\"shop-redis\",\"displayName\":\"Redis\",\"resourceType\":\"Container\",\"state\":\"Exited\"}\n",
    );
    w.poll(1);
    assert_eq!(w.resource("Redis")["state"], "Exited");
}

#[test]
fn a_stream_that_ends_is_started_again_after_a_pause() {
    let mut w = World::running();
    fake::end("describe", 1, "");
    w.poll(10);
    assert_eq!(fake::calls("describe").len(), 1, "not at once");
    w.poll(15);
    assert_eq!(fake::calls("describe").len(), 2);
    assert_eq!(w.state()["resources"].as_array().unwrap().len(), 19, "the last known state stays meanwhile");
    fake::print("describe", "{\"name\":\"only\",\"resourceType\":\"Project\"}\n");
    w.poll(1);
    assert_eq!(w.state()["resources"].as_array().unwrap().len(), 1, "a new stream replaces it");

    fake::end("ps", 1, "\u{274c} Failed to look for AppHosts.\n");
    w.poll(1);
    assert_eq!((&w.state()["phase"], &w.state()["message"]), (&json!("error"), &json!("Failed to look for AppHosts.")));
    w.poll(25);
    assert_eq!(fake::calls("ps").len(), 2);
    w.app_host_runs();
    assert_eq!(w.state()["phase"], "ready");
}

#[test]
fn follows_the_console_of_one_resource_at_a_time() {
    let mut w = World::running();
    w.ask(json!({"op": "console", "name": "API-jvkcrgrb"}));
    w.poll(1);
    assert_eq!(fake::calls("logs")[0][..3], ["logs", "API-jvkcrgrb", "--follow"]);
    fake::print("logs", "{\"resourceName\":\"API\",\"timestamp\":\"t\",\"content\":\"hi\",\"isError\":false}\n");
    w.poll(1);
    fake::print("logs", "{\"resourceName\":\"API\",\"timestamp\":\"t\",\"content\":\"oh\",\"isError\":true}\n");
    w.poll(1);
    let sent = w.sent("console");
    assert_eq!(
        sent[0],
        json!({"op": "console", "name": "API-jvkcrgrb", "reset": true, "lines": [{"time": "t", "text": "hi", "error": false, "resource": "API"}]})
    );
    assert_eq!((&sent[1]["reset"], &sent[1]["lines"][0]["error"]), (&json!(false), &json!(true)));
    w.ask(json!({"op": "console", "name": "postgres-password"}));
    w.poll(1);
    assert_eq!(fake::calls("logs").len(), 1, "parameters have no console");
}

#[test]
fn follows_all_consoles_at_once() {
    let mut w = World::running();
    w.ask(json!({"op": "console", "name": "*"}));
    w.poll(1);
    assert_eq!(fake::calls("logs")[0][..2], ["logs", "--follow"], "no resource named");
    fake::print("logs", "{\"resourceName\":\"API\",\"timestamp\":\"t\",\"content\":\"hi\",\"isError\":false}\n");
    w.poll(1);
    assert_eq!(w.sent("console")[0]["lines"][0]["resource"], "API");
}

#[test]
fn telemetry_leaves_attributes_out() {
    let mut w = World::running();
    let log = json!([{"message": "Boom", "severity": "Error", "resourceName": "API", "source": "S",
        "attributes": {"Token": "do-not-show", "exception.message": "why"}}]);
    let span = json!([{"traceId": "a1", "spanId": "1", "name": "GET /", "status": "Error", "attributes": {"k": "do-not-show"}}]);
    let table = "\u{1b}[38;5;8m09:42:04.305\u{1b}[0m \u{1b}[38;5;12mINFO\u{1b}[0m \u{1b}[38;5;37mAPI\u{1b}[0m Boom";
    fake::print("otel logs Json", &format!("{log}\n"));
    fake::print("otel logs Table", &format!("{table}\na second line of it\n"));
    fake::print("otel spans", &format!("{span}\n"));
    w.poll(1);
    let commands: Vec<_> = fake::calls("otel").iter().map(|c| c[1].clone()).collect();
    assert_eq!(commands, ["logs", "logs", "spans"]);
    assert_eq!(w.sent("structured")[0]["items"][0]["exception"], "why");
    assert_eq!(w.sent("times")[0]["items"], json!([["09:42:04.305", "API Boom"]]));
    assert_eq!(w.sent("spans")[0]["items"][0]["error"], true);
    assert!(!format!("{:?}", w.host.view_messages()).contains("do-not-show"));
}

#[test]
fn serves_one_page_at_a_time() {
    let mut w = World::running();
    let tab = |w: &mut World, op: &str| {
        let event = ViewEvent::Other {
            kind: "tab-message".into(),
            data: json!({"key": "main", "text": json!({"op": op}).to_string()}).to_string(),
        };
        w.plugin.handle(TAB, event, &w.host.invocation()).unwrap();
    };
    w.ask(json!({"op": "tab"}));
    assert!(w.host.web_tabs().contains_key(&(TAB.into(), "main".into())));
    tab(&mut w, "ready");
    w.poll(3);
    assert_eq!(w.sent("elsewhere").len(), 3, "the panel says where it is shown");
    tab(&mut w, "poll");
    w.poll(8);
    assert!(w.sent("reload").is_empty());
    w.poll(1);
    assert_eq!(w.sent("reload").len(), 1, "a hidden tab stops asking: the panel takes over");
    w.ask(json!({"op": "ready"}));
    tab(&mut w, "ready");
    let closed = ViewEvent::Other { kind: "tab-closed".into(), data: json!({"key": "main"}).to_string() };
    w.plugin.handle(TAB, closed, &w.host.invocation()).unwrap();
    w.poll(1);
    assert_eq!(w.sent("reload").len(), 2, "and at once when it closes");
}

#[test]
fn runs_exactly_the_chosen_action() {
    let mut w = World::running();
    let restart = json!({"op": "run", "name": "shop-redis", "command": "restart"});
    w.ask(restart.clone());
    let expected = ["resource", "shop-redis", "restart", "--apphost", HOST, "--nologo", "--non-interactive"];
    assert_eq!(fake::calls("resource"), [expected]);
    assert_eq!(w.resource("Redis")["pending"], "restart");
    w.ask(restart);
    assert_eq!(fake::calls("resource").len(), 1);
    assert!(w.host.notifications()[0].body.contains("busy"));
    fake::end("resource", 0, "");
    w.poll(1);
    assert_eq!(w.resource("Redis")["pending"], Value::Null);
}

#[test]
fn refuses_what_the_resource_cannot_do() {
    let mut w = World::running();
    w.ask(json!({"op": "run", "name": "API-jvkcrgrb", "command": "start"}));
    w.ask(json!({"op": "run", "name": "postgres-password", "command": "delete-parameter"}));
    assert!(fake::calls("resource").is_empty());
    assert_eq!(w.host.notifications()[0].body, "can't start API: it is Running");
}

#[test]
fn a_failed_action_says_why_even_when_the_page_is_hidden() {
    let mut w = World::running();
    w.ask(json!({"op": "run", "name": "shop-redis", "command": "stop"}));
    let tick = |w: &mut World| {
        let event = w.host.fire_timer(&timer_id("/project")).unwrap();
        w.plugin.handle_events(&[event], &w.host.invocation());
    };
    tick(&mut w);
    fake::end("resource", 16, "❌ Failed to stop it.\n📄 See logs at /x\n");
    tick(&mut w);
    let n = &w.host.notifications()[0];
    assert_eq!((n.title.as_str(), n.body.as_str()), ("Couldn't stop Redis", "Failed to stop it."));
    assert!(w.host.timers().is_empty(), "nothing left to wait for");
}

#[test]
fn never_sends_environment_values_or_the_login_token() {
    let w = World::running();
    let sent = format!("{:?}", w.host.view_messages());
    assert!(stream().contains("do-not-show"), "the sample must hold a secret for this to test anything");
    assert!(!sent.contains("do-not-show") && !sent.contains("t=tok"));
}

#[test]
fn explains_a_missing_permission() {
    let host = MockHost::install().with_capabilities(&["project.read"]);
    let mut w = World { host, plugin: Aspire::default() };
    w.ask(json!({"op": "ready"}));
    w.poll(1);
    assert!(w.state()["message"].as_str().unwrap().contains("Settings › Plugins"));
}

#[test]
fn a_reloaded_page_gets_everything_back() {
    let mut w = World::running();
    w.ask(json!({"op": "ui", "state": {"selected": "API"}}));
    w.ask(json!({"op": "ready"}));
    assert_eq!(w.sent("ui"), [json!({"op": "ui", "state": {"selected": "API"}})]);
    assert_eq!(w.state()["phase"], "ready");
    w.poll(1);
    assert_eq!(fake::calls("otel").len(), 6, "its logs are read again from the start");
}

#[test]
fn opens_the_dashboard_signed_in() {
    let mut w = World::running();
    w.plugin.run_command("dashboard", &w.host.invocation(), None).unwrap();
    assert_eq!(w.host.opened_urls(), ["http://localhost:1/login?t=tok"]);
}
