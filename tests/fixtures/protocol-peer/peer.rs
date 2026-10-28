// Test-only inert corpus and live host peer; not a production protocol validator.
use std::collections::BTreeMap;
use std::io::{self, BufRead, Write};

#[derive(Clone, Debug, PartialEq)]
enum Json {
    Null,
    Bool(bool),
    Number(std::string::String),
    String(std::string::String),
    Array(Vec<Json>),
    Object(BTreeMap<std::string::String, Json>),
}
use Json::*;
type Result<T, E = &'static str> = std::result::Result<T, E>;

impl Json {
    fn get(&self, key: &str) -> Result<&Json> {
        match self {
            Object(v) => v.get(key).ok_or("missing key"),
            _ => Err("not object"),
        }
    }
    fn text(&self) -> Result<&str> {
        match self {
            String(v) => Ok(v),
            _ => Err("not string"),
        }
    }
    fn array(&self) -> Result<&[Json]> {
        match self {
            Array(v) => Ok(v),
            _ => Err("not array"),
        }
    }
    fn keys(&self, keys: &[&str]) -> Result<()> {
        match self {
            Object(v) if v.len() == keys.len() && keys.iter().all(|k| v.contains_key(*k)) => Ok(()),
            _ => Err("unexpected keys"),
        }
    }
    fn encode(&self) -> std::string::String {
        match self {
            Null => "null".into(),
            Bool(v) => v.to_string(),
            Number(v) => v.clone(),
            String(v) => {
                let mut out = std::string::String::from("\"");
                for ch in v.chars() {
                    match ch {
                        '"' => out.push_str("\\\""),
                        '\\' => out.push_str("\\\\"),
                        c if c < ' ' => out.push_str(&format!("\\u{:04x}", c as u32)),
                        c => out.push(c),
                    }
                }
                out.push('"');
                out
            }
            Array(v) => format!(
                "[{}]",
                v.iter().map(Json::encode).collect::<Vec<_>>().join(",")
            ),
            Object(v) => format!(
                "{{{}}}",
                v.iter()
                    .map(|(k, v)| format!("{}:{}", String(k.clone()).encode(), v.encode()))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
        }
    }
}
fn object(fields: &[(&str, Json)]) -> Json {
    Object(
        fields
            .iter()
            .map(|(k, v)| ((*k).into(), v.clone()))
            .collect(),
    )
}
fn string(v: &str) -> Json {
    String(v.into())
}
fn require(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err("invalid fixture frame")
    }
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}
impl Parser<'_> {
    fn whitespace(&mut self) {
        while self
            .bytes
            .get(self.pos)
            .is_some_and(|b| b" \t\r\n".contains(b))
        {
            self.pos += 1;
        }
    }
    fn take(&mut self) -> Result<u8> {
        let b = *self.bytes.get(self.pos).ok_or("truncated JSON")?;
        self.pos += 1;
        Ok(b)
    }
    fn hex4(&mut self) -> Result<u32> {
        let mut n = 0;
        for _ in 0..4 {
            n = n * 16 + (self.take()? as char).to_digit(16).ok_or("bad escape")?;
        }
        Ok(n)
    }
    fn quoted(&mut self) -> Result<std::string::String> {
        require(self.take()? == b'"')?;
        let mut out = Vec::new();
        loop {
            match self.take()? {
                b'"' => return std::string::String::from_utf8(out).map_err(|_| "invalid UTF8"),
                b'\\' => match self.take()? {
                    b'"' => out.push(b'"'),
                    b'\\' => out.push(b'\\'),
                    b'/' => out.push(b'/'),
                    b'b' => out.push(8),
                    b'f' => out.push(12),
                    b'n' => out.push(10),
                    b'r' => out.push(13),
                    b't' => out.push(9),
                    b'u' => {
                        let mut n = self.hex4()?;
                        if (0xd800..=0xdbff).contains(&n) {
                            require(self.take()? == b'\\' && self.take()? == b'u')?;
                            let low = self.hex4()?;
                            require((0xdc00..=0xdfff).contains(&low))?;
                            n = 0x10000 + (n - 0xd800) * 1024 + low - 0xdc00;
                        }
                        let ch = char::from_u32(n).ok_or("invalid scalar")?;
                        out.extend_from_slice(ch.encode_utf8(&mut [0; 4]).as_bytes());
                    }
                    _ => return Err("bad escape"),
                },
                b if b < 32 => return Err("control byte"),
                b => out.push(b),
            }
        }
    }
    fn value(&mut self, depth: usize) -> Result<Json> {
        require(depth <= 32)?;
        self.whitespace();
        match *self.bytes.get(self.pos).ok_or("missing value")? {
            b'"' => Ok(String(self.quoted()?)),
            b'{' | b'[' => {
                let is_object = self.take()? == b'{';
                let close = if is_object { b'}' } else { b']' };
                let mut map = BTreeMap::new();
                let mut list = Vec::new();
                self.whitespace();
                if self.bytes.get(self.pos) != Some(&close) {
                    loop {
                        self.whitespace();
                        if is_object {
                            let key = self.quoted()?;
                            self.whitespace();
                            require(self.take()? == b':')?;
                            let value = self.value(depth + 1)?;
                            require(map.insert(key, value).is_none())?;
                        } else {
                            list.push(self.value(depth + 1)?);
                        }
                        self.whitespace();
                        if self.bytes.get(self.pos) == Some(&close) {
                            break;
                        }
                        require(self.take()? == b',')?;
                    }
                }
                require(self.take()? == close)?;
                Ok(if is_object { Object(map) } else { Array(list) })
            }
            b't' | b'f' | b'n' => {
                let (literal, value): (&[u8], Json) = match self.bytes[self.pos] {
                    b't' => (b"true", Bool(true)),
                    b'f' => (b"false", Bool(false)),
                    _ => (b"null", Null),
                };
                for b in literal {
                    require(self.take()? == *b)?;
                }
                Ok(value)
            }
            b'-' | b'0'..=b'9' => {
                let start = self.pos;
                if self.bytes.get(self.pos) == Some(&b'-') {
                    self.pos += 1;
                }
                match self.take()? {
                    b'0' => (),
                    b'1'..=b'9' => {
                        while self.bytes.get(self.pos).is_some_and(u8::is_ascii_digit) {
                            self.pos += 1;
                        }
                    }
                    _ => return Err("bad number"),
                }
                if self.bytes.get(self.pos) == Some(&b'.') {
                    self.pos += 1;
                    let digits = self.pos;
                    while self.bytes.get(self.pos).is_some_and(u8::is_ascii_digit) {
                        self.pos += 1;
                    }
                    require(self.pos > digits)?;
                }
                if self.bytes.get(self.pos).is_some_and(|b| b"eE".contains(b)) {
                    self.pos += 1;
                    if self.bytes.get(self.pos).is_some_and(|b| b"+-".contains(b)) {
                        self.pos += 1;
                    }
                    let digits = self.pos;
                    while self.bytes.get(self.pos).is_some_and(u8::is_ascii_digit) {
                        self.pos += 1;
                    }
                    require(self.pos > digits)?;
                }
                let raw =
                    std::str::from_utf8(&self.bytes[start..self.pos]).map_err(|_| "bad number")?;
                let n: f64 = raw.parse().map_err(|_| "bad number")?;
                require(n.is_finite() && n.abs() <= 9007199254740991.0)?;
                Ok(Number(raw.into()))
            }
            _ => Err("invalid JSON"),
        }
    }
}
fn decode(bytes: &[u8]) -> Result<Json> {
    std::str::from_utf8(bytes).map_err(|_| "invalid UTF8")?;
    let mut parser = Parser { bytes, pos: 0 };
    let value = parser.value(0)?;
    parser.whitespace();
    require(parser.pos == bytes.len())?;
    Ok(value)
}
fn identifier(value: &Json) -> Result<()> {
    let text = value.text()?;
    require(!text.is_empty() && text.len() <= 256)
}
fn corpus_peer(control: &Json) -> Result<Json> {
    let operation = control.get("operation")?.text()?;
    if operation == "handshake" {
        require(control.get("major")? == &Number("1".into()))?;
        let features = control.get("requiredFeatures")?;
        require(
            features
                .array()?
                .iter()
                .all(|v| v == &string("core.session.v1")),
        )?;
        return decode(
            format!(
                r#"{{"jsonrpc":"2.0","id":"request","method":"client.handshake","params":{{"protocols":[{{"major":1,"minor":0}}],"applicationVersion":{{"major":0,"minor":1,"patch":0}},"peer":{{"kind":"client","declaredId":"client"}},"requiredFeatures":{},"optionalFeatures":[],"requiredInteractions":[],"optionalInteractions":[],"limits":{{"frameBytes":65536,"nesting":16,"identifierBytes":256,"collectionEntries":128}}}}}}"#,
                features.encode()
            )
            .as_bytes(),
        );
    }
    let bytes = if let Ok(hex) = control.get("hex") {
        let hex = hex.text()?;
        require(hex.len() % 2 == 0)?;
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).map_err(|_| "bad hex"))
            .collect::<Result<Vec<_>>>()?
    } else {
        let padding = match control.get("padding") {
            Ok(Number(n)) => n.parse().map_err(|_| "bad padding")?,
            _ => 0,
        };
        format!("{}{}", " ".repeat(padding), control.get("raw")?.text()?).into_bytes()
    };
    require(bytes.len() <= 1024 && bytes.last() == Some(&b'\n'))?;
    let value = decode(&bytes)?;
    require(value.get("jsonrpc")? == &string("2.0"))?;
    identifier(value.get("id")?)?;
    match operation {
        "request" => {
            value.keys(&["jsonrpc", "id", "method", "params"])?;
            let (field, status) = match value.get("method")?.text()? {
                "client.session.detach" => ("attachmentId", "detached"),
                "client.session.unsubscribe" => ("subscriptionId", "unsubscribed"),
                _ => return Err("unknown method"),
            };
            let params = value.get("params")?;
            params.keys(&[field])?;
            identifier(params.get(field)?)?;
            Ok(object(&[
                ("jsonrpc", string("2.0")),
                ("id", value.get("id")?.clone()),
                ("result", object(&[("status", string(status))])),
            ]))
        }
        "replay" => {
            value.keys(&["jsonrpc", "id", "result"])?;
            let result = value.get("result")?;
            result.keys(&["kind", "identity", "events", "cursor", "more"])?;
            require(
                result.get("kind")? == &string("events")
                    && result.get("events")?.array()?.is_empty(),
            )?;
            let identity = result.get("identity")?;
            identity.keys(&["runtimeId", "historyId", "sessionId"])?;
            for key in ["runtimeId", "historyId", "sessionId"] {
                identifier(identity.get(key)?)?;
            }
            let cursor = result.get("cursor")?.text()?;
            require(
                cursor == "0"
                    || (!cursor.starts_with('0')
                        && !cursor.is_empty()
                        && cursor.bytes().all(|b| b.is_ascii_digit())),
            )?;
            require(matches!(result.get("more")?, Bool(_)))?;
            Ok(value)
        }
        "failure" => {
            value.keys(&["jsonrpc", "id", "error"])?;
            let error = value.get("error")?;
            error.keys(&["code", "message"])?;
            match error.get("code")? {
                Number(n) => {
                    n.parse::<i64>().map_err(|_| "not integer")?;
                }
                _ => return Err("not number"),
            }
            require(error.get("message")?.text()?.len() <= 1024)?;
            Ok(value)
        }
        _ => Err("unknown operation"),
    }
}
fn send(value: Json) {
    println!("{}", value.encode());
    io::stdout().flush().unwrap();
}
fn reply(request: &Json, result: Json) {
    send(object(&[
        ("jsonrpc", string("2.0")),
        ("id", request.get("id").unwrap().clone()),
        ("result", result),
    ]));
}
fn live(package: Json) -> Result<()> {
    let handshake = format!(
        r#"{{"jsonrpc":"2.0","id":"p:handshake","method":"host.handshake","params":{{"protocols":[{{"major":1,"minor":0}}],"applicationVersion":{{"major":0,"minor":1,"patch":0}},"package":{},"requiredFeatures":["host.supervision.v1"],"optionalFeatures":[],"limits":{{"frameBytes":65536,"nesting":16,"identifierBytes":256,"collectionEntries":128}}}}}}"#,
        package.encode()
    );
    send(decode(handshake.as_bytes())?);
    let mut instance = Null;
    let mut waiting = BTreeMap::new();
    for line in io::stdin().lock().lines() {
        let request = decode(line.map_err(|_| "stdin error")?.as_bytes())?;
        if request.get("id")? == &string("p:handshake") {
            instance = request
                .get("result")?
                .get("instance")?
                .get("instanceId")?
                .clone();
            send(object(&[
                ("jsonrpc", string("2.0")),
                ("id", string("p:ready")),
                ("method", string("host.ready")),
                (
                    "params",
                    object(&[
                        ("instanceId", instance.clone()),
                        ("status", string("ready")),
                    ]),
                ),
            ]));
            continue;
        }
        let method = match request.get("method") {
            Ok(v) => v.text()?,
            Err(_) => continue,
        };
        let params = request.get("params")?;
        let base = |id: &Json, status: &str| {
            object(&[
                ("instanceId", instance.clone()),
                ("invocationId", id.clone()),
                ("status", string(status)),
            ])
        };
        match method {
            "plugin.invoke" => {
                let id = params.get("invocationId")?;
                let input = params.get("input")?;
                if input == &string("wait") {
                    waiting.insert(id.text()?.to_owned(), request);
                } else {
                    let mut result = base(
                        id,
                        if input == &string("fail") {
                            "failed"
                        } else {
                            "completed"
                        },
                    );
                    if let Object(fields) = &mut result {
                        if input == &string("fail") {
                            fields.insert("effects".into(), string("none"));
                            fields.insert("reason".into(), string("fixture failure"));
                        } else {
                            fields.insert("output".into(), input.clone());
                        }
                    }
                    reply(&request, result);
                }
            }
            "plugin.cancel" => {
                let id = params.get("invocationId")?;
                reply(&request, base(id, "accepted"));
                let original = waiting.remove(id.text()?).ok_or("unknown cancellation")?;
                let mut result = base(id, "cancelled");
                if let Object(fields) = &mut result {
                    fields.insert("effects".into(), string("none"));
                }
                reply(&original, result);
            }
            "plugin.ping" => reply(
                &request,
                object(&[
                    ("instanceId", instance.clone()),
                    ("nonce", params.get("nonce")?.clone()),
                    ("status", string("alive")),
                ]),
            ),
            "plugin.shutdown" => {
                reply(
                    &request,
                    object(&[
                        ("instanceId", instance.clone()),
                        ("status", string("accepted")),
                    ]),
                );
                return Ok(());
            }
            _ => return Err("unknown host method"),
        }
    }
    Ok(())
}
fn main() {
    let args: Vec<_> = std::env::args().collect();
    if args.get(1).map(|v| v.as_str()) == Some("--live") {
        live(decode(args[2].as_bytes()).unwrap()).unwrap();
    } else {
        let controls = decode(&std::fs::read(&args[1]).unwrap()).unwrap();
        let results = controls
            .array()
            .unwrap()
            .iter()
            .map(|control| {
                let response = corpus_peer(control);
                object(&[
                    ("name", control.get("name").unwrap().clone()),
                    ("accepted", Bool(response.is_ok())),
                    ("response", response.unwrap_or(Null)),
                ])
            })
            .collect();
        send(Array(results));
    }
}
