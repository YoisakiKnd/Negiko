codex-approval.pty and codex-idle.pty are 28×100 raw recordings of codex-cli
0.157.1 (macOS, xterm-256color, alternate screen). Two runs in a temporary
trusted, empty demo directory used an isolated HOME/CODEX_HOME and a local
mock Responses API. Both received the prompt “hello”. One mock response
requested escalated exec_command for “echo hello”; recording stopped at the
unanswered permission dialog. The other response was “Hello!”. Paths were
replaced with width-preserving /tmp/xxx…/demo placeholders. Both contain
actual working frames. Replay as data, not by printing to a live terminal.

codex-osc9.pty is one complete OSC 9 frame from another real run of the
same approval scenario with tui.notification_method="osc9" and PTY focus
out. No permission was granted.

The Claude Code and Gemini TOML fixtures are synthetic; neither CLI was
installed on the recording host. They are examples, not compatibility claims.
