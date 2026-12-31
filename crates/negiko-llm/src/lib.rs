#![forbid(unsafe_code)]
//! Native streaming adapters for a shared canonical conversation.

mod assist;
mod completions;
mod messages;
mod responses;
mod router;
pub mod web;

pub use router::*;
pub use web::{FetchedPage, WebClient, WebError};
