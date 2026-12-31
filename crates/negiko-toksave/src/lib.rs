#![forbid(unsafe_code)]
//! Deterministic, local transformations. Apply to observations before caching,
//! not to user messages, source files on disk, or signed assistant blocks.
pub mod cli_compressor;
pub mod epoch_compactor;
pub mod estimator;
pub mod file_dedup;
pub mod lazy_tools;
pub mod ledger;
pub mod projection;
pub mod scrubber;
pub use cli_compressor::*;
pub use epoch_compactor::*;
pub use estimator::*;
pub use file_dedup::*;
pub use lazy_tools::*;
pub use ledger::*;
pub use negiko_protocol::{TokenSavingsSnapshot, ToolSpec};
pub use projection::*;
