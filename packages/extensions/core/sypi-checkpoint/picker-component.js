export function pickerComponent(picker, handleHotkey) {
  const handleKey = (data) => {
    if (!handleHotkey(data)) picker.handleInput(data);
  };
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") handleKey(event.data);
      else picker.inputLayer.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    pointerPolicy: "full",
    render: (width, context) => picker.render(width, context),
    renderViewport: (width, rows, context) => picker.renderViewport(width, rows, context),
    handleInput: handleKey,
    invalidate: () => picker.invalidate(),
    dispose: () => picker.dispose(),
  };
}
