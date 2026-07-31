# Official optional packages

Official SyPi optionals live in one owning package per child directory. Each package uses the
public extension API, owns its dependencies and tests, and stays outside core runtime behavior.

The root boundary gate rejects undeclared package directories, imports that escape package
ownership, and direct access to root core modules.
