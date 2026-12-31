async function refresh(retry) {
  const state = await chrome.runtime.sendMessage({retry});
  document.getElementById("status").textContent = state.connected
    ? "Connected · " + state.tabs + " managed tabs" : "Disconnected";
}
document.getElementById("retry").onclick = () => refresh(true);
refresh(false);
