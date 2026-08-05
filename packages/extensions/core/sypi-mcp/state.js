export function findConnection(state, serverName) {
  return state.connections.find((connection) => connection.server === serverName);
}
