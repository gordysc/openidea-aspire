# Aspire for OpenIDEA

The dashboard of your running [Aspire](https://aspire.dev) AppHost, inside [OpenIDEA](https://github.com/l0ng-ai/openidea).

![The overview of a running AppHost: every resource with its state, live activity, recent errors and failed traces](docs/overview.png)

- **Overview:** what needs attention, incoming requests of the last 15 minutes, recent errors and failed traces, or a graph of what depends on what. For one resource: status, endpoints, its last console lines, relationships, health checks and properties.
- **Console logs:** of one resource or all, with terminal colours, links, a filter and pause.
- **Structured logs:** by resource and level; select a line for its source and exception.
- **Traces:** recent requests, each opening into a timeline of its spans.
- **Actions:** start, stop, restart, rebuild, open an endpoint.

**Metrics** opens the browser dashboard, because the Aspire CLI has no command for them.

## Install

You need OpenIDEA 0.1.61 or later, the Aspire CLI (tested with 17.0.2), and Rust. The plugin is built from source:

```sh
rustup target add wasm32-wasip2
cargo install --git https://github.com/l0ng-ai/openidea --tag v0.1.61 ide-host --bin openidea-plugin

git clone https://github.com/gordysc/openidea-aspire
cd openidea-aspire
openidea-plugin build
openidea-plugin link
```

## Use

Run your AppHost, then one of these commands in the IDE:

| Command | Opens |
| --- | --- |
| **Open Aspire Dashboard** | an editor tab |
| **Show Aspire Tool Window** | the bottom panel |
| **Open Aspire Dashboard in Browser** | Aspire's own dashboard, signed in |

The dashboard shows in one place at a time, the tab or the panel.

## Permissions

| Permission | Risk | Why |
| --- | --- | --- |
| `process:aspire` | high | Runs the Aspire CLI, the only source of everything on the page: `ps` and `describe` for the resources, `logs` and `otel` for logs and traces. It also runs `resource <name> <command>` when you select start, stop, restart or rebuild, and never by itself. |
| `project.read` | low | Finds the AppHost that belongs to the open project. |

OpenIDEA rates every `process:` permission as high risk, because a program can do anything you can. This plugin can run `aspire` and no other program.

## Privacy

The plugin has no network access of its own and sends your data nowhere: it only talks to the Aspire CLI on your machine. Parameters are listed by name, and environment variables, arguments and connection strings never reach the page: their values can be secrets. Log text is shown as your app wrote it.

## Contributing

Found a bug or have an idea? [Open an issue](https://github.com/gordysc/openidea-aspire/issues). Pull requests from others aren't accepted: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Icons, fonts and colours are by others: see [NOTICE.md](NOTICE.md). This is not an official Aspire or Microsoft project.
