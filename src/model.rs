//! What the Aspire CLI prints, reduced to what the plugin shows. Environment
//! variables, arguments and connection strings can hold secrets: they are never
//! deserialized, and of the properties only the ones named in [`Properties`].

use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeMap;

fn null_default<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Url {
    #[serde(default, deserialize_with = "null_default")]
    pub name: String,
    pub display_name: Option<String>,
    #[serde(default, deserialize_with = "null_default")]
    pub url: String,
    #[serde(default, deserialize_with = "null_default")]
    pub is_internal: bool,
}

impl Url {
    pub fn label(&self) -> &str {
        self.display_name.as_deref().filter(|s| !s.is_empty()).unwrap_or(&self.name)
    }

    pub fn is_web(&self) -> bool {
        self.url.starts_with("http://") || self.url.starts_with("https://")
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct ResourceCommand {
    #[serde(default, deserialize_with = "null_default")]
    pub state: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Group {
    Project,
    Executable,
    Container,
    Other,
    Parameter,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Relationship {
    #[serde(rename = "type", default, deserialize_with = "null_default")]
    pub kind: String,
    #[serde(default, deserialize_with = "null_default")]
    pub resource_name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct HealthReport {
    #[serde(default, deserialize_with = "null_default")]
    pub status: String,
    pub description: Option<String>,
}

/// The properties that can't hold a secret.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default)]
pub struct Properties {
    #[serde(rename(deserialize = "container.image", serialize = "image"))]
    pub image: Option<String>,
    #[serde(rename(deserialize = "container.id", serialize = "containerId"))]
    pub container_id: Option<String>,
    #[serde(rename(deserialize = "container.lifetime", serialize = "lifetime"))]
    pub lifetime: Option<String>,
    #[serde(rename(deserialize = "project.path", serialize = "project"))]
    pub project: Option<String>,
    #[serde(rename(deserialize = "project.launchProfile", serialize = "profile"))]
    pub profile: Option<String>,
    #[serde(rename(deserialize = "executable.path", serialize = "executable"))]
    pub executable: Option<String>,
    #[serde(rename(deserialize = "executable.workDir", serialize = "folder"))]
    pub folder: Option<String>,
    #[serde(rename(deserialize = "executable.pid", serialize = "pid"))]
    pub pid: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resource {
    /// Unique (`API-jvkcrgrb`); what the CLI is called with.
    pub name: String,
    pub display_name: Option<String>,
    #[serde(default, deserialize_with = "null_default")]
    pub resource_type: String,
    pub resource_type_display_name: Option<String>,
    pub state: Option<String>,
    pub state_style: Option<String>,
    pub health_status: Option<String>,
    pub start_timestamp: Option<String>,
    pub stop_timestamp: Option<String>,
    pub exit_code: Option<i32>,
    #[serde(default, deserialize_with = "null_default")]
    pub properties: Properties,
    #[serde(default, deserialize_with = "null_default")]
    pub urls: Vec<Url>,
    #[serde(default, deserialize_with = "null_default")]
    pub commands: BTreeMap<String, ResourceCommand>,
    #[serde(default, deserialize_with = "null_default")]
    pub relationships: Vec<Relationship>,
    #[serde(default, deserialize_with = "null_default")]
    pub health_reports: BTreeMap<String, HealthReport>,
}

impl Resource {
    pub fn label(&self) -> &str {
        self.display_name.as_deref().filter(|s| !s.is_empty()).unwrap_or(&self.name)
    }

    pub fn group(&self) -> Group {
        match self.resource_type.as_str() {
            "Project" => Group::Project,
            "Executable" => Group::Executable,
            "Container" => Group::Container,
            "Parameter" => Group::Parameter,
            _ => Group::Other,
        }
    }

    pub fn can(&self, command: &str) -> bool {
        self.commands.get(command).is_some_and(|c| c.state == "Enabled")
    }

    pub fn has_logs(&self) -> bool {
        matches!(self.group(), Group::Project | Group::Executable | Group::Container)
    }

    /// Names of the other resources this one has a `kind` relationship to.
    pub fn related(&self, kind: &str) -> Vec<&str> {
        let mut names: Vec<&str> = self
            .relationships
            .iter()
            .filter(|r| r.kind == kind && r.resource_name != self.name)
            .map(|r| r.resource_name.as_str())
            .collect();
        names.sort_unstable();
        names.dedup();
        names
    }

    /// `Running`, or `Running · Unhealthy` when there is something to say.
    pub fn status(&self) -> String {
        let state = self.state.as_deref().filter(|s| !s.is_empty()).unwrap_or("Unknown");
        match self.health_status.as_deref() {
            Some(h) if !h.is_empty() && h != "Healthy" => format!("{state} · {h}"),
            _ => state.to_owned(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppHost {
    pub app_host_path: String,
    #[serde(default, deserialize_with = "null_default")]
    pub app_host_pid: u64,
    /// Holds a login token: opened, never shown.
    pub dashboard_url: Option<String>,
}

impl AppHost {
    /// `Shop.AppHost` for `…/Shop.AppHost.csproj`.
    pub fn name(&self) -> &str {
        let file = self.app_host_path.rsplit(['/', '\\']).next().unwrap_or_default();
        file.strip_suffix(".csproj").unwrap_or(file)
    }

    pub fn same_run(&self, other: &AppHost) -> bool {
        self.app_host_path == other.app_host_path && self.app_host_pid == other.app_host_pid
    }
}

/// A line of `aspire ps --follow --format Json --output Snapshot`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub app_hosts: Vec<AppHost>,
}

impl Snapshot {
    /// The running AppHosts under `root`, the one nearest to it first.
    pub fn under(mut self, root: &str) -> Vec<AppHost> {
        let root = root.trim_end_matches(['/', '\\']);
        self.app_hosts.retain(|h| h.app_host_path.strip_prefix(root).is_some_and(|rest| rest.starts_with(['/', '\\'])));
        self.app_hosts
            .sort_by(|a, b| (a.app_host_path.len(), &a.app_host_path).cmp(&(b.app_host_path.len(), &b.app_host_path)));
        self.app_hosts
    }
}

/// Splits streamed output into whole lines.
#[derive(Debug, Default)]
pub struct Lines(String);

impl Lines {
    pub fn push(&mut self, chunk: &str) -> Vec<String> {
        self.0.push_str(chunk);
        let Some(end) = self.0.rfind('\n') else {
            return Vec::new();
        };
        let rest = self.0.split_off(end + 1);
        let whole = std::mem::replace(&mut self.0, rest);
        whole.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_owned).collect()
    }
}

/// Text without terminal colours and hyperlinks.
pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('[') => while chars.next().is_some_and(|c| !('@'..='~').contains(&c)) {},
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\u{7}' {
                        break;
                    }
                    if c == '\u{1b}' {
                        chars.next_if_eq(&'\\');
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// The line of the CLI's stderr that says what went wrong.
pub fn error_line(stderr: &str) -> Option<String> {
    let text = strip_ansi(stderr);
    let lines: Vec<&str> = text
        .lines()
        .map(|l| l.trim().trim_start_matches(|c: char| !c.is_alphanumeric() && !"'\"(/".contains(c)))
        .filter(|l| !l.is_empty() && !l.starts_with("See ") && !l.ends_with("..."))
        .collect();
    lines.iter().find(|l| l.starts_with("Failed")).or(lines.last()).map(|l| (*l).to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_survive_any_split() {
        let mut lines = Lines::default();
        assert!(lines.push("{\"a\"").is_empty());
        assert_eq!(lines.push(":1}\r\n\n{\"b\""), ["{\"a\":1}"]);
        assert_eq!(lines.push(":2}\n"), ["{\"b\":2}"]);
    }

    #[test]
    fn says_what_the_cli_said() {
        let stderr = "\u{1b}[2mScanning for running AppHosts...\u{1b}[0m\n\
            \u{1b}[38;5;9m❌\u{1b}[0m \u{1b}[1;38;5;9mFailed to execute command 'x' on resource 'API'.\u{1b}[0m\n\
            \u{1b}[38;5;15m📄\u{1b}[0m See logs at \u{1b}]8;id=1;file:///l\u{1b}\\/l\u{1b}]8;;\u{1b}\\\n";
        assert_eq!(error_line(stderr).unwrap(), "Failed to execute command 'x' on resource 'API'.");
        assert_eq!(error_line(""), None);
    }

    #[test]
    fn only_app_hosts_of_this_project() {
        let json = r#"{"version":1,"type":"snapshot","appHosts":[
            {"appHostPath":"/p/app/deep/er/B.csproj","appHostPid":2,"dashboardUrl":null},
            {"appHostPath":"/p/app/A.csproj","appHostPid":1},
            {"appHostPath":"/p/app-two/C.csproj","appHostPid":3}]}"#;
        let hosts = serde_json::from_str::<Snapshot>(json).unwrap().under("/p/app/");
        assert_eq!(hosts.iter().map(|h| h.app_host_pid).collect::<Vec<_>>(), [1, 2]);
    }

    #[test]
    fn nulls_and_missing_fields_are_fine() {
        let r: Resource =
            serde_json::from_str(r#"{"name":"x","urls":null,"commands":null,"resourceType":null}"#).unwrap();
        assert_eq!((r.label(), r.status().as_str(), r.group()), ("x", "Unknown", Group::Other));
    }

    #[test]
    fn unhealthy_is_part_of_the_status() {
        let mut r =
            Resource { state: Some("Running".into()), health_status: Some("Healthy".into()), ..Default::default() };
        assert_eq!(r.status(), "Running");
        r.health_status = Some("Unhealthy".into());
        assert_eq!(r.status(), "Running · Unhealthy");
    }

    #[test]
    fn related_resources_once_and_never_itself() {
        let r: Resource = serde_json::from_str(
            r#"{"name":"fs","relationships":[{"type":"Reference","resourceName":"fs"},
            {"type":"Reference","resourceName":"b"},{"type":"Reference","resourceName":"b"},
            {"type":"WaitFor","resourceName":"c"}]}"#,
        )
        .unwrap();
        assert_eq!((r.related("Reference"), r.related("WaitFor")), (vec!["b"], vec!["c"]));
    }
}
