# Contributing

Bug reports, ideas and pull requests are welcome. For a larger change, open an issue first, so we can agree on the direction before you write it.

## Reporting a bug

Include the versions of OpenIDEA and the Aspire CLI (`aspire --version`), what you did, and what you saw. Remove secrets first: the output of `aspire describe` contains environment values, and the dashboard's address contains a login token.

## Set up

Follow [Install](README.md#install). A linked plugin reloads by itself after each `openidea-plugin build`. The page's tests also need [Node.js](https://nodejs.org).

## How it works

The plugin in `src/` runs the Aspire CLI (`ps`, `describe`, `logs` and `otel`, mostly with `--follow`) and posts what changed to the page in `web/`. The page asks four times a second while it is visible; a hidden page asks for nothing.

| File | What it does |
| --- | --- |
| `src/lib.rs` | commands, and messages to and from the page |
| `src/session.rs` | the running AppHost: which streams to follow, and what they said |
| `src/model.rs` | what the CLI prints, as types |
| `src/cli.rs` | starting the CLI, and a fake one for the tests |
| `web/app.js` | the page |
| `web/ui.js` | its building blocks: elements, icons, times, log text |
| `web/telemetry.js` | traces and activity, worked out from spans |
| `web/layout.js` | placing the dependency graph |

The page is plain JavaScript and CSS, with no build step or dependencies.

## Before you open a pull request

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
node --test tests/
openidea-plugin build
```

Please also:

- add a test for what you fix or add in `src/`, `web/telemetry.js` or `web/layout.js`
- try a change to the page in the IDE, in light and dark, as a tab and in the bottom panel
- add a screenshot to the pull request if the page looks different

## Rules to keep

- **Secrets stay out.** `src/model.rs` lists the properties that may be read. Don't add environment variables, arguments, connection strings or parameter values, and don't send span attributes to the page.
- **Text stays text.** Logs and names come from the running app. Put them on the page with `el()`, never as HTML.
- **Few processes.** The IDE allows a plugin eight at a time, and six are in use, so that two actions can run.

## License

By contributing, you agree that your work is under the [MIT License](LICENSE).
