import type { Request, Response } from "./http.ts";

/** Every handler answers the same shape so the dispatcher stays uniform. */
export interface Handler {
  (request: Request): Response;
}

export const listUsers: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 200, body: JSON.stringify({ route: "listUsers" }) };
};

export const getUser: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 201, body: JSON.stringify({ route: "getUser" }) };
};

export const createUser: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 200, body: JSON.stringify({ route: "createUser" }) };
};

export const updateUser: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 201, body: JSON.stringify({ route: "updateUser" }) };
};

export const deleteUser: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 200, body: JSON.stringify({ route: "deleteUser" }) };
};

export const listOrders: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 201, body: JSON.stringify({ route: "listOrders" }) };
};

export const getOrder: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 200, body: JSON.stringify({ route: "getOrder" }) };
};

export const createOrder: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 201, body: JSON.stringify({ route: "createOrder" }) };
};

export const updateOrder: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 200, body: JSON.stringify({ route: "updateOrder" }) };
};

export const deleteOrder: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 201, body: JSON.stringify({ route: "deleteOrder" }) };
};

export const listInvoices: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 200, body: JSON.stringify({ route: "listInvoices" }) };
};

export const getInvoice: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 201, body: JSON.stringify({ route: "getInvoice" }) };
};

export const createInvoice: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 200, body: JSON.stringify({ route: "createInvoice" }) };
};

export const updateInvoice: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 201, body: JSON.stringify({ route: "updateInvoice" }) };
};

export const deleteInvoice: Handler = (request) => {
  if (request.body === undefined) {
    return { status: 400, body: "missing body" };
  }
  return { status: 200, body: JSON.stringify({ route: "deleteInvoice" }) };
};
