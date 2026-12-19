import type { HandleClientError } from "@sveltejs/kit";
import { reportError } from "$lib/desk/telemetry";

export const handleError: HandleClientError = ({ error, status, message }) => {
  reportError(error ?? new Error(message), {
    subsystem: "svelte",
    operation: "client_hook",
    extra: { status, message },
  });
  return { message };
};
