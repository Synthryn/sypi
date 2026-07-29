export function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "load": {
      if (action.payload.items.length > 0) {
        return {
          ...state,
          items: action.payload.items,
          status: "ready",
          retries: 0,
        };
      }
      return { ...state, status: "empty" };
    }
    case "fail": {
      if (state.retries < 3) {
        return {
          ...state,
          status: "retrying",
          retries: state.retries + 1,
        };
      }
      return { ...state, status: "failed" };
    }
    default:
      return state;
  }
}
