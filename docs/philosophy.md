# Philosophy

SyPi is a coding agent designed for clear, inspectable work. It keeps product
state outside user repositories, makes optional integrations explicit, and
uses small focused domains with strict boundaries.

Extensions add capabilities without depending on one another. Shared behavior
lives in core only when it has more than one consumer. Configuration, storage,
and terminal UI follow the same conventions across the product so behavior is
predictable and easy to review.

SyPi is distributed under MIT. Required third-party attribution is preserved in
[`LICENSE`](../LICENSE) and [`THIRD-PARTY-NOTICES`](../THIRD-PARTY-NOTICES).
