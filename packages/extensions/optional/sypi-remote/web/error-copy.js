function normalized(value) {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim().toLowerCase() : "";
}

function titleCase(value) {
  return value.length === 0 ? value : `${value[0].toLocaleUpperCase()}${value.slice(1)}`;
}

function withoutPrefix(value, prefix) {
  const message = normalized(value);
  return message.replace(new RegExp(`^${prefix}:\\s*`, "u"), "");
}

function uploadErrorCopy(value) {
  const message = normalized(value);
  if (/unavailable|disabled|picker|capability/iu.test(message))
    return "Attachments are unavailable";
  if (/unsupported|not an accepted|media type|filename|format/iu.test(message))
    return "That file type is not supported";
  if (/limit|too large|too big|exceeds|reduced below/iu.test(message))
    return "That attachment is too large";
  return "Attachment could not be prepared";
}

function uploadWarningCopy(value) {
  const message = normalized(value);
  if (/unavailable|disabled|picker|capability/iu.test(message))
    return "Attachments are unavailable";
  if (/limit|too many|remove an attachment/iu.test(message))
    return "Remove an attachment before adding another";
  if (/unsupported|not an accepted|media type|filename|format/iu.test(message))
    return "That file type is not supported";
  if (/no (?:files?|photos?) selected/iu.test(message)) return "Choose a file to attach";
  return "Attachment could not be added";
}

export { uploadErrorCopy };

export function uploadStatusCopy(value, kind = "info") {
  if (kind === "error") return uploadErrorCopy(value);
  if (kind === "warning") return uploadWarningCopy(value);
  const message = withoutPrefix(value, "upload");
  if (/^preparing \d+ attachments?$/u.test(message)) return titleCase(message);
  if (/^\d+ attachments? (?:need attention|ready)$/u.test(message)) return titleCase(message);
  if (message === "photos and files can be added before sending") return titleCase(message);
  return message === "" ? "" : "Attachment status updated";
}

function actionErrorCopy(value) {
  const message = normalized(value);
  if (/clipboard|copy|paste/iu.test(message)) return "Clipboard action could not be completed";
  if (/dictat|voice|recogn/iu.test(message)) return "Voice input could not start";
  if (/speech|speak|read/iu.test(message))
    return /stop/iu.test(message) ? "Read aloud could not stop" : "Read aloud could not start";
  if (/file|photo|attachment/iu.test(message)) return "Attachment could not be prepared";
  return "Action could not be completed";
}

function actionWarningCopy(value) {
  const message = normalized(value);
  if (/clipboard/iu.test(message)) {
    if (/empty/iu.test(message)) return "Clipboard is empty";
    if (/focus/iu.test(message)) return "Focus the message field before pasting";
    return "Clipboard access is unavailable";
  }
  if (/dictat|voice|recogn/iu.test(message)) return "Voice input is unavailable in this browser";
  if (/speech|speak|read/iu.test(message)) return "Read aloud is unavailable in this browser";
  if (/no assistant reply|no assistant message/iu.test(message))
    return "There is no assistant reply to copy yet";
  if (/no (?:files?|photos?) selected/iu.test(message)) return "Choose a file to attach";
  if (/agent switching|action is unavailable/iu.test(message)) return "This action is unavailable";
  if (/offline/iu.test(message)) return "Offline; queued work will wait for reconnect";
  return "Action could not be completed";
}

function actionInfoCopy(value) {
  const message = withoutPrefix(value, "actions");
  if (/^last reply copied$/u.test(message)) return "Last reply copied";
  if (/^clipboard pasted$/u.test(message)) return "Clipboard pasted";
  if (/^listening$/u.test(message)) return "Listening";
  if (/^reading reply$/u.test(message)) return "Reading reply";
  if (/^stopped reading$/u.test(message)) return "Stopped reading";
  if (/^dictation stopped$/u.test(message)) return "Dictation stopped";
  if (/^connection restored$/u.test(message)) return "Connection restored";
  if (/^reconnecting$/u.test(message)) return "Reconnecting";
  if (message.startsWith("switched to ") || message === "agent switched") return "Agent switched";
  if (/^\d+ (?:photos?|files?) ready$/u.test(message)) return titleCase(message);
  return message === "" ? "" : "Action updated";
}

export function actionStatusCopy(value, kind = "info") {
  if (kind === "error") return actionErrorCopy(value);
  if (kind === "warning") return actionWarningCopy(value);
  return actionInfoCopy(value);
}

function preferenceErrorCopy(value) {
  const message = normalized(value);
  if (/notification/iu.test(message)) return "Notifications could not be enabled";
  if (/speech|speak|read|voice/iu.test(message))
    return /stop/iu.test(message) ? "Read aloud could not stop" : "Read aloud could not start";
  return "Preference could not be updated";
}

function preferenceWarningCopy(value) {
  const message = normalized(value);
  if (/blocked|denied/iu.test(message)) return "Notifications are blocked in browser settings";
  if (/permission needed|push/iu.test(message)) return "Allow notifications to receive alerts";
  if (/notification/iu.test(message)) {
    if (/blocked|denied/iu.test(message)) return "Notifications are blocked in browser settings";
    return "Notifications are unavailable in this browser or host";
  }
  if (/muted|privacy/iu.test(message)) return "Voice preview is muted for privacy";
  if (/turned off|disabled/iu.test(message)) return "Read aloud is turned off";
  if (/speech|speak|read|voice/iu.test(message)) return "Read aloud is unavailable in this browser";
  return "Preference could not be updated";
}

function preferenceInfoCopy(value) {
  const message = withoutPrefix(value, "preferences");
  if (/^notifications (?:enabled|are already enabled)$/u.test(message)) return titleCase(message);
  if (/^permission granted$/u.test(message)) return "Permission granted";
  if (/^reading the voice preview$/u.test(message)) return "Reading the voice preview";
  if (/^stopped reading$/u.test(message)) return "Stopped reading";
  if (/^preview only; nothing speaks automatically$/u.test(message)) return titleCase(message);
  return message === "" ? "" : "Preference updated";
}

export function preferenceStatusCopy(value, kind = "info") {
  if (kind === "error") return preferenceErrorCopy(value);
  if (kind === "warning") return preferenceWarningCopy(value);
  return preferenceInfoCopy(value);
}
