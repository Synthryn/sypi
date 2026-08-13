export function createPickerInputLayer(onKey) {
  return {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") onKey(event.data);
    },
  };
}
export function createPickerCancelClaim(isActive, onKey) {
  return {
    rung: "focused-layer",
    isActive,
    settle: (gesture) => onKey(gesture.data),
  };
}
