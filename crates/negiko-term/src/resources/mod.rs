//! Bounded resource admission ledger for terminal grid, history, search, links, and Kitty graphics.
mod budget;
mod tracked;

pub use budget::{Budget, Denied, Kind, Lease, Scope, current, initialize};
pub(crate) use tracked::Tracked;
