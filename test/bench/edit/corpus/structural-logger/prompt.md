Every `console.log(...)` call under `src/` should go through the project logger instead: replace each with `logger.debug(...)`, keeping the arguments as they are.
