"""Stdlib fixture for the shared inert corpus, not a production protocol validator."""

import json
import math
import re
import sys
from pathlib import Path


def require(condition):
    if not condition:
        raise ValueError("invalid fixture frame")


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def number(value):
    result = float(value)
    require(math.isfinite(result) and abs(result) <= 9007199254740991)
    return int(value) if re.fullmatch(r"-?\d+", value) else result


def invalid_constant(_value):
    raise ValueError("nonfinite number")


def decode(frame):
    require(len(frame) <= 1024 and frame.endswith(b"\n"))
    return json.loads(
        frame.decode("utf-8", errors="strict"),
        object_pairs_hook=unique_object,
        parse_int=number,
        parse_float=number,
        parse_constant=invalid_constant,
    )


def keys(value, expected):
    require(isinstance(value, dict) and set(value) == set(expected))


def identifier(value):
    require(isinstance(value, str) and 1 <= len(value.encode("utf-8")) <= 256)


def peer(control):
    if control["operation"] == "handshake":
        require(control["major"] == 1)
        require(set(control["requiredFeatures"]) <= {"core.session.v1"})
        request = {
            "jsonrpc": "2.0", "id": "request", "method": "client.handshake",
            "params": {
                "protocols": [{"major": 1, "minor": 0}],
                "applicationVersion": {"major": 0, "minor": 1, "patch": 0},
                "peer": {"kind": "client", "declaredId": "client"},
                "requiredFeatures": control["requiredFeatures"],
                "optionalFeatures": [], "requiredInteractions": [], "optionalInteractions": [],
                "limits": {
                    "frameBytes": 65536, "nesting": 16,
                    "identifierBytes": 256, "collectionEntries": 128,
                },
            },
        }
        return (json.dumps(request) + "\n").encode("utf-8")
    frame = (
        bytes.fromhex(control["hex"])
        if "hex" in control
        else (" " * control.get("padding", 0) + control["raw"]).encode("utf-8")
    )
    value = decode(frame)
    require(value["jsonrpc"] == "2.0")
    identifier(value["id"])
    operation = control["operation"]
    if operation == "request":
        keys(value, ["jsonrpc", "id", "method", "params"])
        field, status = {
            "client.session.detach": ("attachmentId", "detached"),
            "client.session.unsubscribe": ("subscriptionId", "unsubscribed"),
        }[value["method"]]
        keys(value["params"], [field])
        identifier(value["params"][field])
        reply = {"jsonrpc": "2.0", "id": value["id"], "result": {"status": status}}
    elif operation == "replay":
        keys(value, ["jsonrpc", "id", "result"])
        result = value["result"]
        keys(result, ["kind", "identity", "events", "cursor", "more"])
        require(result["kind"] == "events" and result["events"] == [])
        keys(result["identity"], ["runtimeId", "historyId", "sessionId"])
        for item in result["identity"].values():
            identifier(item)
        require(isinstance(result["cursor"], str))
        require(re.fullmatch(r"0|[1-9][0-9]*", result["cursor"]) is not None)
        require(type(result["more"]) is bool)
        reply = value
    else:
        require(operation == "failure")
        keys(value, ["jsonrpc", "id", "error"])
        keys(value["error"], ["code", "message"])
        require(type(value["error"]["code"]) is int)
        require(isinstance(value["error"]["message"], str))
        require(len(value["error"]["message"].encode("utf-8")) <= 1024)
        reply = value
    return (json.dumps(reply, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")


def main():
    controls = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    accepted = 0
    rejected = 0
    for control in controls:
        try:
            response = peer(control)
        except (ValueError, KeyError, TypeError, UnicodeError) as error:
            assert not control["accepted"], (control["name"], str(error))
            rejected += 1
        else:
            assert control["accepted"], control["name"]
            decoded = decode(response)
            if control["operation"] == "request":
                request = decode(control["raw"].encode("utf-8"))
                assert decoded["id"] == request["id"]
                expected = "detached" if request["method"] == "client.session.detach" else "unsubscribed"
                assert decoded["result"] == {"status": expected}
            elif control["operation"] != "handshake":
                assert decoded == decode(control["raw"].encode("utf-8"))
            else:
                assert decoded["method"] == "client.handshake"
                assert decoded["params"]["protocols"] == [{"major": 1, "minor": 0}]
                assert decoded["params"]["requiredFeatures"] == ["core.session.v1"]
            accepted += 1
    assert accepted > 0 and rejected > 0
    print(f"SDK_DATA_COHORT_OK ({len(controls)} cases: {accepted} accepted, {rejected} rejected)")


def live():
    package = json.loads(sys.argv[2])

    def send(value):
        print(json.dumps(value), flush=True)

    def reply(request, result):
        send({"jsonrpc": "2.0", "id": request["id"], "result": result})

    send({"jsonrpc": "2.0", "id": "p:handshake", "method": "host.handshake", "params": {
        "protocols": [{"major": 1, "minor": 0}],
        "applicationVersion": {"major": 0, "minor": 1, "patch": 0},
        "package": package, "requiredFeatures": ["host.supervision.v1"],
        "optionalFeatures": [], "limits": {
            "frameBytes": 65536, "nesting": 16, "identifierBytes": 256, "collectionEntries": 128,
        },
    }})
    waiting = {}
    for line in sys.stdin:
        request = json.loads(line)
        if request["id"] == "p:handshake":
            instance = request["result"]["instance"]["instanceId"]
            send({"jsonrpc": "2.0", "id": "p:ready", "method": "host.ready",
                  "params": {"instanceId": instance, "status": "ready"}})
            continue
        method = request.get("method")
        params = request.get("params", {})
        if method == "plugin.invoke":
            if params["input"] == "wait":
                waiting[params["invocationId"]] = request
            else:
                reply(request, {"instanceId": instance, "invocationId": params["invocationId"],
                                "status": "completed", "output": params["input"]})
        elif method == "plugin.cancel":
            reply(request, {"instanceId": instance, "invocationId": params["invocationId"],
                            "status": "accepted"})
            reply(waiting.pop(params["invocationId"]), {
                "instanceId": instance, "invocationId": params["invocationId"],
                "status": "cancelled", "effects": "none",
            })
        elif method == "plugin.ping":
            reply(request, {"instanceId": instance, "nonce": params["nonce"], "status": "alive"})
        elif method == "plugin.shutdown":
            reply(request, {"instanceId": instance, "status": "accepted"})
            return


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--live":
        live()
    else:
        main()
