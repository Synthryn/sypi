# MCP servers

MCP servers add tools from local programs or remote services. Configure the
servers you trust in the active profile. Install this optional package first
with `/extensions install mcp`, then use `/mcp` to see connection status and available
tools.

With no configured server, MCP adds no tools. A profile can disable a server or
limit it to selected profiles, so changing profiles changes which integrations
are available.

Use `/mcp` to inspect connected, disabled, and failed servers. Read a server's
requirements before enabling it: an MCP server is separate executable code and
may access credentials, files, or network services available to your account.

Keep connection details and secrets out of repositories. Use profile
configuration and the configured credential storage instead.
