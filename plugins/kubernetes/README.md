# Kubernetes

The plugin lets the model look at a cluster and, with your approval on every call, change it. It runs the `kubectl` you already have (nothing is downloaded), with the kubeconfig and credentials kubectl already uses.

## Install

```sh
sypi --plugin install kubernetes
```

Or open `/plugins` in a session, choose **Kubernetes**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface             | What it does                                                                                                                                                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `k8s.contexts`      | The kubeconfig's contexts with cluster and default namespace; the current one is marked and so are the protected ones.                                                                                                                                                                    |
| `k8s.namespaces`    | The namespaces of a context.                                                                                                                                                                                                                                                              |
| `k8s.get`           | Pods (ready, status such as `CrashLoopBackOff`, restarts, age, node), deployments, services, events (newest first), nodes or namespaces as a table. `name`, `selector`, `namespace` or `allNamespaces` narrow it.                                                                         |
| `k8s.describe`      | `kubectl describe` of one object or a kind: spec, conditions, recent events.                                                                                                                                                                                                              |
| `k8s.logs`          | A pod's last lines (`tail`), the `previous` crashed container, `since` a duration, one `container`. The end of long output is kept.                                                                                                                                                       |
| `k8s.top`           | CPU and memory of pods or nodes (needs metrics-server).                                                                                                                                                                                                                                   |
| `k8s.rollout`       | `restart`, `undo` (optionally `toRevision`) or `status` of a deployment, statefulset or daemonset. Restart and undo change the cluster.                                                                                                                                                   |
| `k8s.scale`         | Replicas of a deployment, statefulset or replicaset, up to the `maxReplicas` setting.                                                                                                                                                                                                     |
| `k8s.delete_pod`    | Deletes one pod; its controller starts a replacement.                                                                                                                                                                                                                                     |
| `k8s.diff`          | What applying a workspace manifest (`.yaml`, `.yml`, `.json`) would change, computed by the cluster with a server-side dry run (`kubectl diff`); nothing is changed. Returns the diff and a **digest**.                                                                                   |
| `k8s.apply`         | Applies that manifest. It takes only a digest `k8s.diff` returned in the last 15 minutes, which names the exact file contents, context and namespace that were reviewed: a manifest edited since, or a different target, is refused and nothing is applied.                               |
| `/k8s`              | A panel: the context and namespace as badges (danger tone on a protected context), choices for context, namespace and resource kind, the resources as a table, a describe box (`kind/name`) and a manifest diff box. Read-only. `/k8s <kind>` and `/k8s diff <path>` jump straight there. |
| status line segment | The context kubectl would use now (`k8s dev`), in the danger tone when it is protected. Refreshed whenever a message is committed.                                                                                                                                                        |

Reads (`k8s.contexts`, `k8s.namespaces`, `k8s.get`, `k8s.describe`, `k8s.logs`, `k8s.top`, `k8s.diff`) are marked read-only: plan mode lets them run. `k8s.rollout`, `k8s.scale`, `k8s.delete_pod` and `k8s.apply` **ask every call** and show the exact arguments; no session or saved grant covers a later call. `k8s.rollout` with `action: "status"` changes nothing and is never held by the guard below.

## Protected contexts

A context whose name matches `protectedContexts` (a case-insensitive regular expression, default: `prod` anywhere in the name (not `nonprod` or `non-prod`), `prd` or `live` as a word, or `live` at the start) is protected. A mutation there is refused **before kubectl is asked to change anything** unless you confirm it in a separate question that names the target; no argument of the call can skip it, and a session that cannot show the question refuses the change. The check uses the context the call will actually run in: every kubectl call gets `--context=<that context>`, so switching kubectl's current context elsewhere cannot redirect a call that was checked.

`protectedMutations` sets the policy: `call` (default, the rule above), `never` (always refused, without asking) or `allow` (no guard).

## Pinning

`context` and `namespace` pin every call. A call naming another context or namespace is refused with a message saying so; the panel then shows the pin and offers no choice. Without a pin a call may name a context and namespace, else kubectl's current context and the context's default namespace apply.

## Package settings

Set under Settings > Plugins tab > Package settings > Kubernetes settings; every field is optional.

```json
{
  "context": "dev",
  "namespace": "shop",
  "protectedContexts": "prod|live",
  "protectedMutations": "call",
  "statusFormat": "k8s {context}/{namespace}"
}
```

| Setting              | Meaning                                                               | Default                                        |
| -------------------- | --------------------------------------------------------------------- | ---------------------------------------------- |
| `kubectl`            | The kubectl program (found on PATH and the usual install folders)     | `kubectl`                                      |
| `kubeconfig`         | A kubeconfig file (`KUBECONFIG`); empty is kubectl's own lookup       | empty                                          |
| `context`            | Pin every call to this context                                        | empty                                          |
| `namespace`          | Pin every namespaced call to this namespace                           | empty                                          |
| `protectedContexts`  | Regular expression naming the protected contexts; empty protects none | `prod` (not `nonprod`), `prd`, `live` as words |
| `protectedMutations` | `call`, `never` or `allow`                                            | `call`                                         |
| `timeoutSeconds`     | Seconds a kubectl call may run (1-600)                                | 30                                             |
| `rolloutSeconds`     | Seconds `rollout status` waits (1-600)                                | 60                                             |
| `maxReplicas`        | The most replicas `k8s.scale` sets (1-1000)                           | 50                                             |
| `rows`               | Rows in a table result (1-200)                                        | 50                                             |
| `cellChars`          | Characters of a cell kept (10-300)                                    | 120                                            |
| `outputChars`        | Characters of describe, logs and diff text kept (500-16000)           | 8000                                           |
| `logLines`           | Log lines read when the call gives no `tail` (1-2000)                 | 100                                            |
| `panelRows`          | Rows of the panel's table (1-60)                                      | 12                                             |
| `statusSegment`      | Show the status line segment                                          | true                                           |
| `statusFormat`       | Its text; `{context}` and `{namespace}` are replaced                  | `k8s {context}`                                |
| `statusTone`         | Draw it in the danger tone on a protected context                     | true                                           |

## Limits

- No `kubectl exec`, `port-forward`, `edit` or following logs: nothing that needs a live session.
- Secrets are not listed or described by `k8s.get`; `k8s.describe` may still name one if the model asks for `secrets`, and kubectl hides the values.
- Cloud login plugins (EKS, GKE, AKS) run as kubectl runs them, with the environment of the plugin process.
- The diff digest binds an apply to the manifest and target, not to the cluster's state at the time: a cluster that changed between diff and apply is applied as it is then. A digest stops working 15 minutes after its diff.
