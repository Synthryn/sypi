# @sytui/core

Owns the framework-neutral semantic host, immutable values, lifecycle, and
recovery reference path. It may depend inward on `@sytui/spec`; it never owns a
TTY, framework lifecycle, or terminal byte encoder.

The package currently exports only an uninhabited compile-time boundary marker;
P0-04 and Phase 1 replace it with the actual host contract.
