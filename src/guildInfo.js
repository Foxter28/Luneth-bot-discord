let memberCount = null;
let cachedChannels = []; // [{ id, name, type, parentName }] for /admin channel picker

function setMemberCount(n) { memberCount = typeof n === 'number' && n >= 0 ? n : null; }
function getMemberCount() { return memberCount; }

function setGuildChannels(list) {
  cachedChannels = Array.isArray(list) ? list : [];
}
function getGuildChannels() {
  return cachedChannels;
}

module.exports = { setMemberCount, getMemberCount, setGuildChannels, getGuildChannels };
