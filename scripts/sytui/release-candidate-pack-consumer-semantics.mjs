export function consumerSemanticHarnessSource() {
  return `  const buttonCommandTarget = artifacts.commandTargets?.find(
    (target) => target.semanticCommandId === "activate",
  );
  assert.ok(buttonCommandTarget !== undefined, "packed activation command target is missing");
  const buttonRegion = artifacts.hitRegions.find(
    (region) => region.ownerId === buttonCommandTarget.nodeId,
  );
  assert.ok(buttonRegion !== undefined, "packed activation hit region is missing");
  const buttonColumn = buttonRegion.rect.column + Math.floor(buttonRegion.rect.width / 2);
  const buttonRow = buttonRegion.rect.row + Math.floor(buttonRegion.rect.height / 2);
  const outsideColumn = Math.min(80, buttonRegion.rect.column + buttonRegion.rect.width + 5);
  const outsideRow = Math.min(24, buttonRegion.rect.row + buttonRegion.rect.height + 3);
  const pointerEvent = (action, column, row, pointerId, extra = {}) => ({
    action,
    button: action === "cancel" || action === "wheel" ? "none" : "primary",
    column,
    contactCount: 1,
    contactPolicy: "single-primary",
    delta: action === "wheel" ? -1 : 0,
    device: "mouse",
    isPrimary: true,
    modifiers: [],
    pointerId,
    row,
    routeGeneration: "1",
    type: "mouse",
    ...extra,
  });
  current.input.emitData(
    "\\u001b[<0;2;2M\\u001b[<32;4;2M\\u001b[<0;4;2m\\u001b[<64;5;2M\\u001b[<65;5;2M",
  );
  const pointerStep = await current.app.step();
  assert.ok(pointerStep.events.some((receipt) => receipt.event.type === "mouse" && receipt.event.action === "press"), "packed click input was not observed");
  assert.ok(pointerStep.events.some((receipt) => receipt.event.type === "mouse" && receipt.event.action === "move"), "packed drag input was not observed");
  assert.ok(pointerStep.events.some((receipt) => receipt.event.type === "mouse" && receipt.event.action === "release"), "packed click release was not observed");
  assert.ok(pointerStep.events.some((receipt) => receipt.event.type === "mouse" && receipt.event.action === "wheel"), "packed wheel input was not observed");
  const semanticCommandStart = current.commandInvocations.length;
  const semanticActionStart = current.actionContexts.length;
  const clickPress = await current.app.interaction.dispatchAsync(
    pointerEvent("press", buttonColumn, buttonRow, 11),
  );
  assert.equal(clickPress.ok, true, "packed click press dispatch failed");
  assert.equal(clickPress.value.pointer?.activated, false, "packed click activated before release");
  assert.equal(clickPress.value.pointer?.ownerId, buttonCommandTarget.nodeId, "packed click hit owner changed");
  assert.ok(clickPress.value.pointer?.event !== null, "packed click hit dispatch event is missing");
  const clickRelease = await current.app.interaction.dispatchAsync(
    pointerEvent("release", buttonColumn, buttonRow, 11),
  );
  assert.equal(clickRelease.ok, true, "packed click release dispatch failed");
  assert.equal(clickRelease.value.pointer?.activated, true, "packed click did not activate on release");
  assert.equal(clickRelease.value.pointer?.captured, false, "packed click unexpectedly captured a pointer");
  assert.equal(clickRelease.value.pointer?.ownerId, buttonCommandTarget.nodeId, "packed click release owner changed");
  assert.equal(clickRelease.value.command?.commandId, "activate", "packed click command was not dispatched");
  assert.equal(clickRelease.value.command?.gesture, "activate", "packed click gesture was not activation");
  assert.equal(clickRelease.value.command?.pointer?.phase, "release", "packed click pointer phase was not preserved");
  assert.equal(clickRelease.value.command?.pointer?.device, "mouse", "packed click pointer device was not preserved");
  assert.equal(clickRelease.value.command?.pointer?.pointerId, 11, "packed click pointer identity was not preserved");
  const activationCommands = current.commandInvocations.slice(semanticCommandStart).filter(
    (invocation) => invocation.commandId === "activate" && invocation.gesture === "activate",
  );
  const activationContexts = current.actionContexts.slice(semanticActionStart).filter(
    (context) => context.commandId === "activate" && context.gesture === "activate",
  );
  assert.equal(activationCommands.length, 1, "packed click command callback count changed");
  assert.equal(activationContexts.length, 1, "packed click action callback count changed");
  assert.equal(activationContexts[0].pointer?.pointerId, 11, "packed click action pointer identity was not preserved");
  assert.equal(activationContexts[0].pointer?.phase, "release", "packed click action pointer phase was not preserved");

  const dragPress = await current.app.interaction.dispatchAsync(
    pointerEvent("press", buttonColumn, buttonRow, 12),
  );
  assert.equal(dragPress.ok, true, "packed drag press dispatch failed");
  const dragMove = await current.app.interaction.dispatchAsync(
    pointerEvent("move", outsideColumn, outsideRow, 12),
  );
  assert.equal(dragMove.ok, true, "packed drag move dispatch failed");
  assert.equal(dragMove.value.pointer?.captured, true, "packed drag did not capture its pointer");
  assert.equal(dragMove.value.pointer?.ownerId, buttonCommandTarget.nodeId, "packed drag capture owner changed");
  assert.ok(dragMove.value.pointer?.event !== null, "packed drag event dispatch is missing");
  assert.equal(dragMove.value.command?.commandId, "activate", "packed drag command was not dispatched");
  assert.equal(dragMove.value.command?.gesture, "drag", "packed drag gesture was not preserved");
  assert.equal(dragMove.value.command?.pointer?.phase, "move", "packed drag pointer phase was not preserved");
  assert.equal(dragMove.value.command?.pointer?.device, "mouse", "packed drag pointer device was not preserved");
  assert.equal(dragMove.value.command?.pointer?.pointerId, 12, "packed drag pointer identity was not preserved");
  const dragRelease = await current.app.interaction.dispatchAsync(
    pointerEvent("release", outsideColumn, outsideRow, 12),
  );
  assert.equal(dragRelease.ok, true, "packed drag release dispatch failed");
  assert.equal(dragRelease.value.pointer?.captured, true, "packed drag release lost pointer capture");
  const dragCommands = current.commandInvocations.slice(semanticCommandStart).filter(
    (invocation) => invocation.commandId === "activate" && invocation.gesture === "drag",
  );
  const dragContexts = current.actionContexts.slice(semanticActionStart).filter(
    (context) => context.commandId === "activate" && context.gesture === "drag",
  );
  assert.ok(dragCommands.length >= 1, "packed drag command callback was not observed");
  assert.ok(dragContexts.length >= 1, "packed drag action callback was not observed");
  assert.equal(dragContexts[0].pointer?.pointerId, 12, "packed drag action pointer identity was not preserved");
  assert.equal(dragContexts[0].pointer?.phase, "move", "packed drag action pointer phase was not preserved");

  const wheelDispatch = await current.app.interaction.dispatchAsync(
    pointerEvent("wheel", buttonColumn, buttonRow, 13),
  );
  assert.equal(wheelDispatch.ok, true, "packed public wheel dispatch failed");
  assert.equal(wheelDispatch.value.event.action, "wheel", "packed public wheel action was not preserved");
  assert.equal(wheelDispatch.value.event.device, "mouse", "packed public wheel device was not preserved");

  const touchPress = await current.app.interaction.dispatchAsync(
    pointerEvent("press", buttonColumn, buttonRow, 21, { device: "touch" }),
  );
  assert.equal(touchPress.ok, true, "packed native touch press dispatch failed");
  assert.equal(touchPress.value.event.pointerId, 21, "packed native touch identity was not preserved");
  assert.equal(touchPress.value.event.device, "touch", "packed native touch device was not preserved");
  assert.equal(touchPress.value.event.contactPolicy, "single-primary", "packed touch policy was not preserved");
  const touchCancel = await current.app.interaction.dispatchAsync(
    pointerEvent("cancel", buttonColumn, buttonRow, 21, { device: "touch" }),
  );
  assert.equal(touchCancel.ok, true, "packed native touch cancel dispatch failed");
  assert.equal(touchCancel.value.event.action, "cancel", "packed native touch cancel phase was not preserved");
  assert.equal(touchCancel.value.pointer?.cancelled, true, "packed native touch cancel was not committed");
  const multiContact = await current.app.interaction.dispatchAsync(
    pointerEvent("press", buttonColumn, buttonRow, 22, {
      contactCount: 2,
      contactPolicy: "multi-contact",
    }),
  );
  assert.equal(multiContact.ok, false, "packed multi-contact input was silently collapsed");
  assert.equal(multiContact.error.code, "interaction-pointer-invalid", "packed multi-contact error changed");

  const semanticCoverage = [
    clickRelease.value.pointer?.activated === true ? "activation" : null,
    clickPress.value.pointer?.event !== null && clickRelease.value.pointer?.ownerId === buttonCommandTarget.nodeId ? "hit-dispatch" : null,
    dragMove.value.pointer?.captured === true ? "pointer-capture" : null,
    dragCommands.length >= 1 && dragContexts.length >= 1 ? "drag-dispatch" : null,
    activationCommands.length === 1 && activationContexts.length === 1 && dragCommands.length >= 1 && dragContexts.length >= 1 ? "callback-counts" : null,
    clickRelease.value.command?.pointer?.pointerId === 11 && dragMove.value.command?.pointer?.pointerId === 12 ? "pointer-metadata" : null,
    touchPress.value.event.pointerId === 21 && touchPress.value.event.device === "touch" ? "touch-identity" : null,
    touchCancel.value.event.action === "cancel" && touchCancel.value.pointer?.cancelled === true ? "touch-cancel" : null,
    multiContact.ok === false && multiContact.error.code === "interaction-pointer-invalid" ? "touch-multi-contact" : null,
  ].filter((value) => value !== null);
  assert.deepEqual(semanticCoverage, REQUIRED_TAKEOVER_SEMANTICS, "packed takeover semantic coverage is incomplete");
  takeoverSemanticCoverage = semanticCoverage;
  takeoverSemanticEvidence = {
    activation: {
      activated: clickRelease.value.pointer?.activated === true,
      callbackCount: activationContexts.length,
      commandCount: activationCommands.length,
      hitDispatched: clickPress.value.pointer?.event !== null,
      pointer: {
        device: activationContexts[0].pointer?.device,
        phase: activationContexts[0].pointer?.phase,
        pointerId: activationContexts[0].pointer?.pointerId,
      },
      targetMatched: clickRelease.value.pointer?.ownerId === buttonCommandTarget.nodeId,
    },
    drag: {
      callbackCount: dragContexts.length,
      captured: dragMove.value.pointer?.captured === true,
      commandCount: dragCommands.length,
      hitDispatched: dragMove.value.pointer?.event !== null,
      pointer: {
        device: dragContexts[0].pointer?.device,
        phase: dragContexts[0].pointer?.phase,
        pointerId: dragContexts[0].pointer?.pointerId,
      },
      targetMatched: dragMove.value.pointer?.ownerId === buttonCommandTarget.nodeId,
    },
    touch: {
      cancelPhase: touchCancel.value.event.action,
      cancelled: touchCancel.value.pointer?.cancelled === true,
      contactPolicy: touchPress.value.event.contactPolicy,
      device: touchPress.value.event.device,
      identityPreserved: touchPress.value.event.pointerId === 21,
      multiContactRejected: multiContact.ok === false && multiContact.error.code === "interaction-pointer-invalid",
      pointerId: touchPress.value.event.pointerId,
    },
  };

`;
}
