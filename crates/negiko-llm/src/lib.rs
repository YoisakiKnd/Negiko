#![forbid(unsafe_code)]
//! Native streaming adapters for a shared canonical conversation.

mod completions;
mod messages;
mod responses;
mod router;

pub use router::*;
