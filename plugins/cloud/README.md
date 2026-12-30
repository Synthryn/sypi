# Cloud

The plugin lets the model look at your cloud accounts through the command line clients you already have: `aws`, `gcloud` and `az`. Nothing is downloaded and no credential is read by the plugin: each client uses its own sign-in (profiles, `gcloud auth`, `az login`). A client that is not installed is simply absent.

Reads are the default. A command that could change anything is refused unless you allow it in the settings, and then it still asks for your approval on every call, showing the exact command.

## Install

```sh
sypi --plugin install cloud
```

Or open `/plugins` in a session, choose **Cloud**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cloud.whoami`      | Who each client acts as: profile / project / subscription, account id, signed-in user or role, region, and whether it counts as production. Reports clients that are not installed or not signed in as such.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `cloud.list`        | Compute instances, functions, buckets or databases as a table: EC2, Lambda, S3, RDS; Compute Engine, Cloud Functions, Cloud Storage, Cloud SQL; VMs, Function Apps, storage accounts, SQL servers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `cloud.describe`    | Every field the client reports for one instance (name or id), function, bucket or database, with environment variables, start-up metadata and keys masked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cloud.logs`        | Recent logs of a function or service: a CloudWatch group (a Lambda name or a `/log/group`), Cloud Logging for a function or Cloud Run service, the activity log of an Azure function app. The newest lines are kept. For Azure application logs use `cloud.query` with `az monitor app-insights query`.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `cloud.query`       | One command that only reads (`aws sts get-caller-identity`, `gcloud compute zones list`, `az group list`...). Refused: anything that changes, anything paid (Cost Explorer) and anything that returns secrets (see `blockedReads`). Cost-free reads only. Environment variables, start-up metadata, keys and the user part and query of web addresses in a JSON answer read `[masked]`. Only reads known to hold metadata alone (`METADATA` in `src/command.ts`) may use `--query`, `--format` or another `--output`; every other one is taken as whole JSON. Logged text (`aws logs tail`, `filter-log-events`, `gcloud functions logs read`, `cloud.logs`) has no keys: only text matching a known secret pattern is masked there. |
| `cloud.run`         | One command that may change things. It runs only when `allowCommands` lists a pattern that matches it, and the person approves **this exact call every time** (no session or saved grant). The result echoes the command that ran.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `/cloud`            | A panel: provider, account and region as badges (danger tone on production), choices for provider, account and resource kind, the resources as a table, a describe box and a recent-logs box. Read-only. `/cloud aws functions` jumps straight there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| status line segment | The account the next call would act as (`aws prod-main`), in the danger tone on a production account. Refreshed whenever a message is committed; AWS needs no client call for it, gcloud and az are asked at most once per `identitySeconds`. No timers run at idle.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

`cloud.whoami`, `cloud.list`, `cloud.describe` and `cloud.logs` are marked read-only: plan mode lets them run. `cloud.query` is not, because the model writes its command: it asks on every call, showing the command, and plan mode blocks it.

## Commands are not shell lines

A `command` starts with the client (`aws ec2 describe-instances --output json`). There is no shell: pipes, redirects, `;`, `&`, backticks and `$(...)` are refused (put them in quotes when they belong to a value). The service comes first: flags before it are refused. `--profile`, `--region`, `--endpoint-url`, `--project`, `--account`, `--subscription` and the flags that print credentials are refused; use the call's `account` and `region` instead, which honour the pins below.

## Changes

`allowCommands` is a list of patterns: the client name, then words in which `*` stands for any characters. A pattern matches the start of the command.

```json
{
  "allowCommands": [
    "aws ec2 start-instances",
    "aws ec2 stop-instances",
    "gcloud compute instances reset",
    "az vm restart"
  ]
}
```

`aws ec2` would allow every EC2 operation; keep patterns narrow. With the list empty (the default) `cloud.run` refuses everything and nothing reaches the client. Every call that is allowed still needs your approval, which shows the arguments.

## Production accounts

A profile, project or subscription (or its account id) matching `productionPattern` (case-insensitive regular expression, default: `prod` anywhere in the name (not `nonprod` or `non-prod`), `prd` or `live` as a word, or `live` at the start) is production. It shows in the danger tone in the status line, the panel and `cloud.whoami`. The same applies to a change whose command names a matching project, subscription or resource. Before a change there the client does not run until you confirm it in a dialog that names the account; without an answer nothing runs. `productionMutations` sets the policy: `call` (default), `never` or `allow`.

## Pinning

`awsProfile`, `awsRegion`, `gcloudProject`, `gcloudRegion`, `gcloudConfiguration` and `azureSubscription` pin every call: the client runs as that account (through `AWS_PROFILE`, `CLOUDSDK_CORE_PROJECT`, `--subscription`...), a call naming another account or region is refused with a message saying so, and the panel shows the pin and offers no account choice. A gcloud region pin sets the default region; a command may still pass its own `--region`. Without a pin a call may name an account and region, else the client's own apply.

## Package settings

Set under Settings > Plugins tab > Package settings > Cloud settings; every field is optional.

| Setting                                                                                           | Meaning                                                                                                                                                             | Default                |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `aws`, `gcloud`, `az`                                                                             | The client programs (found on PATH, `path` and the usual install folders)                                                                                           | the names              |
| `path`                                                                                            | Absolute folders searched first                                                                                                                                     | none                   |
| `provider`                                                                                        | `auto` (the first client found), `aws`, `gcloud` or `az`: the default for the panel, status and calls without `provider`                                            | `auto`                 |
| `awsProfile` `awsRegion` `gcloudProject` `gcloudRegion` `gcloudConfiguration` `azureSubscription` | Pins                                                                                                                                                                | empty                  |
| `productionPattern`                                                                               | Regular expression naming production accounts; empty has none                                                                                                       | see the text above     |
| `productionMutations`                                                                             | `call`, `never` or `allow`                                                                                                                                          | `call`                 |
| `allowCommands`                                                                                   | Patterns `cloud.run` may execute                                                                                                                                    | none                   |
| `readCommands`                                                                                    | Extra patterns `cloud.query` accepts as reads                                                                                                                       | none                   |
| `blockedReads`                                                                                    | Patterns `cloud.query` refuses although they read (paid or secret-bearing; see the defaults in `src/config.ts`: Cost Explorer, secret and parameter values, tokens) | built in               |
| `timeoutSeconds`                                                                                  | Seconds a client call may run (1-600)                                                                                                                               | 30                     |
| `rows`                                                                                            | Rows in a table result (1-200)                                                                                                                                      | 50                     |
| `cellChars`                                                                                       | Characters of a cell kept (10-300)                                                                                                                                  | 120                    |
| `outputChars`                                                                                     | Characters of describe, logs and command output kept (500-16000)                                                                                                    | 8000                   |
| `logLines`                                                                                        | Log lines when the call gives no `tail` (1-2000)                                                                                                                    | 100                    |
| `logSince`                                                                                        | How far back logs read when the call gives no `since` (`30m`, `2h`, `1d`)                                                                                           | `1h`                   |
| `panelRows`                                                                                       | Rows of the panel's table (1-60)                                                                                                                                    | 12                     |
| `identitySeconds`                                                                                 | Seconds an identity is remembered (0-86400)                                                                                                                         | 120                    |
| `statusSegment`                                                                                   | Show the status line segment                                                                                                                                        | true                   |
| `statusFormat`                                                                                    | Its text; `{provider}`, `{account}` and `{region}` are replaced                                                                                                     | `{provider} {account}` |
| `statusTone`                                                                                      | Draw it in the danger tone on a production account                                                                                                                  | true                   |

## Limits

- Listing and describing read the whole listing the client returns (up to 4 MB) and pick the item; very large accounts should narrow with the account and region.
- Azure `cloud.logs` shows the control-plane activity log of the function app, not its application output.
- The read-only list is explicit (see `READS` in `src/command.ts`); a read it does not know is refused. Add it with `readCommands`.
- `cloud.run` cannot tell what a change will do; the allow pattern, the approval and the production guard are the safeguards.
