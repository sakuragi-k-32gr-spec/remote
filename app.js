let peer = null;
let localStream = null;
let dataConn = null;
let mediaCall = null;
let localAgentWs = null;
let isHost = false;
let lastMoveTime = 0;

const statusBadge = document.getElementById('status-badge');
const setupPanel = document.getElementById('setup-panel');
const viewerPanel = document.getElementById('viewer-panel');
const remoteVideo = document.getElementById('remote-video');
const videoContainer = document.getElementById('video-container');
const remoteCursor = document.getElementById('remote-cursor');
const chatLog = document.getElementById('chat-log');
const fixedHostIdInput = document.getElementById('fixed-host-id');
const targetPeerIdInput = document.getElementById('target-peer-id');

videoContainer.setAttribute('tabindex', '0');

// ==========================================
// 0. 固定IDの初期生成と読み込み（localStorage）
// ==========================================
function loadSavedIds() {
  let savedHostId = localStorage.getItem('p2p_fixed_host_id');
  if (!savedHostId) {
    // 初回のみランダムなIDを生成してブラウザに永続保存
    savedHostId = 'pc-' + Math.random().toString(36).substring(2, 10);
    localStorage.setItem('p2p_fixed_host_id', savedHostId);
  }
  fixedHostIdInput.value = savedHostId;

  // クライアント側で前回接続したIDも復元
  const savedTargetId = localStorage.getItem('p2p_last_target_id');
  if (savedTargetId) {
    targetPeerIdInput.value = savedTargetId;
  }
}
loadSavedIds();

// カスタムIDの保存ボタン
document.getElementById('btn-save-id').addEventListener('click', () => {
  const newId = fixedHostIdInput.value.trim();
  if (!newId) return alert('IDを入力してください。');
  localStorage.setItem('p2p_fixed_host_id', newId);
  alert(`固定ID「${newId}」を保存しました。次回以降もこのIDが使われます。`);
});

function initPeer(customId = null) {
  return new Peer(customId, {
    debug: 2,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  });
}

function updateStatus(text, stateClass) {
  statusBadge.textContent = text;
  statusBadge.className = `badge ${stateClass}`;
}

function appendLog(sender, text) {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  div.innerHTML = `<span>[${time}] ${sender}:</span>${escapeHtml(text)}`;
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

// ローカルのPythonエージェントへ接続（ホスト側専用）
function connectLocalAgent() {
  try {
    localAgentWs = new WebSocket('ws://127.0.0.1:8765');
    localAgentWs.onopen = () => {
      appendLog('システム', '✅ Python操作エージェント接続完了（OS全体のマウス・キーボード操作が有効です）');
    };
    localAgentWs.onerror = () => {
      appendLog('システム', '⚠️ Pythonエージェントが起動していないため、画面閲覧＆ポインターのみ有効です。');
      localAgentWs = null;
    };
    localAgentWs.onclose = () => {
      localAgentWs = null;
    };
  } catch (e) {
    localAgentWs = null;
  }
}

// ==========================================
// 1. ホスト側（操作されるPC）の処理
// ==========================================
document.getElementById('btn-start-host').addEventListener('click', async () => {
  const hostId = fixedHostIdInput.value.trim();
  if (!hostId) return alert('固定IDを入力してください。');
  localStorage.setItem('p2p_fixed_host_id', hostId);

  try {
    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30 },
      audio: true
    });

    isHost = true;
    updateStatus('サーバー接続中...', 'ready');
    connectLocalAgent();
    peer = initPeer(hostId); // 固定IDを指定して起動

    peer.on('error', (err) => {
      if (err.type === 'unavailable-id') {
        alert(`エラー: ID「${hostId}」は現在他のタブまたは別のPCで使用中です。別のIDに変更して保存してください。`);
      } else {
        alert('接続エラー: ' + err.type + '\n' + err.message);
      }
      cleanup();
    });

    peer.on('open', (id) => {
      document.getElementById('my-peer-id').value = id;
      document.getElementById('host-info').classList.remove('hidden');
      document.getElementById('btn-start-host').classList.add('hidden');
      updateStatus(`待機中 (ID: ${id})`, 'ready');
    });

    peer.on('connection', (conn) => {
      dataConn = conn;
      setupDataConnection();
      mediaCall = peer.call(conn.peer, localStream);

      remoteVideo.srcObject = localStream;
      remoteVideo.muted = true;
      showViewer(`ホスト（固定ID: ${hostId}）`);
      updateStatus('接続中', 'connected');
    });

    localStream.getVideoTracks()[0].onended = () => cleanup();
  } catch (err) {
    alert('画面共有がキャンセルされたか、許可されませんでした。\n' + err.message);
  }
});

document.getElementById('btn-copy-id').addEventListener('click', () => {
  const idInput = document.getElementById('my-peer-id');
  idInput.select();
  navigator.clipboard.writeText(idInput.value);
  alert('接続IDをコピーしました！');
});

// ==========================================
// 2. クライアント側（操作するPC）の処理
// ==========================================
document.getElementById('btn-connect').addEventListener('click', () => {
  const targetId = targetPeerIdInput.value.trim();
  if (!targetId) return alert('接続IDを入力してください。');
  localStorage.setItem('p2p_last_target_id', targetId); // 接続先IDを記憶

  isHost = false;
  peer = initPeer();

  peer.on('open', () => {
    updateStatus('接続試行中...', 'ready');
    dataConn = peer.connect(targetId);
    setupDataConnection();

    peer.on('call', (call) => {
      mediaCall = call;
      call.answer();
      call.on('stream', (stream) => {
        remoteVideo.srcObject = stream;
        showViewer(`クライアント（接続先: ${targetId}）`);
        updateStatus('接続中', 'connected');
        videoContainer.focus();
      });
    });
  });

  peer.on('error', (err) => {
    alert('接続エラー: ' + err.type + '\nホスト側が「画面共有を開始」しているか確認してください。');
    cleanup();
  });
});

// ==========================================
// 3. データ通信（チャット & OS遠隔操作イベント）
// ==========================================
function setupDataConnection() {
  dataConn.on('open', () => {
    appendLog('システム', 'P2P通信が確立しました。');
  });

  dataConn.on('data', (data) => {
    if (data.type === 'chat') {
      appendLog('相手', data.text);
      return;
    }

    if (isHost && data.type === 'control') {
      if (localAgentWs && localAgentWs.readyState === WebSocket.OPEN) {
        localAgentWs.send(JSON.stringify(data));
      } else if (data.action === 'mousemove' || data.action === 'mousedown') {
        remoteCursor.classList.remove('hidden');
        remoteCursor.style.left = `${data.x * 100}%`;
        remoteCursor.style.top = `${data.y * 100}%`;
      }
    }
  });

  dataConn.on('close', () => {
    alert('相手との接続が切れました。');
    cleanup();
  });
}

function getNormalizedCoords(e) {
  const rect = remoteVideo.getBoundingClientRect();
  const videoRatio = remoteVideo.videoWidth / remoteVideo.videoHeight;
  const elementRatio = rect.width / rect.height;

  let renderWidth = rect.width;
  let renderHeight = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (elementRatio > videoRatio) {
    renderWidth = rect.height * videoRatio;
    offsetX = (rect.width - renderWidth) / 2;
  } else {
    renderHeight = rect.width / videoRatio;
    offsetY = (rect.height - renderHeight) / 2;
  }

  const x = Math.max(0, Math.min(1, (e.clientX - rect.left - offsetX) / renderWidth));
  const y = Math.max(0, Math.min(1, (e.clientY - rect.top - offsetY) / renderHeight));
  return { x, y };
}

function sendControl(payload) {
  if (isHost || !dataConn || !dataConn.open) return;
  dataConn.send({ type: 'control', ...payload });
}

videoContainer.addEventListener('mousemove', (e) => {
  const now = Date.now();
  if (now - lastMoveTime < 25) return;
  lastMoveTime = now;
  const { x, y } = getNormalizedCoords(e);
  sendControl({ action: 'mousemove', x, y });
});

videoContainer.addEventListener('mousedown', (e) => {
  videoContainer.focus();
  const { x, y } = getNormalizedCoords(e);
  sendControl({ action: 'mousedown', x, y, button: e.button });
});

videoContainer.addEventListener('mouseup', (e) => {
  sendControl({ action: 'mouseup', button: e.button });
});

videoContainer.addEventListener('contextmenu', (e) => {
  if (!isHost) e.preventDefault();
});

videoContainer.addEventListener('wheel', (e) => {
  if (isHost) return;
  e.preventDefault();
  sendControl({ action: 'wheel', deltaY: e.deltaY });
}, { passive: false });

videoContainer.addEventListener('keydown', (e) => {
  if (isHost) return;
  e.preventDefault();
  sendControl({ action: 'keydown', key: e.key });
});

videoContainer.addEventListener('keyup', (e) => {
  if (isHost) return;
  e.preventDefault();
  sendControl({ action: 'keyup', key: e.key });
});

document.getElementById('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text || !dataConn || !dataConn.open) return;

  dataConn.send({ type: 'chat', text });
  appendLog('自分', text);
  input.value = '';
});

function showViewer(roleText) {
  setupPanel.classList.add('hidden');
  viewerPanel.classList.remove('hidden');
  document.getElementById('role-label').textContent = `モード: ${roleText}`;
}

function cleanup() {
  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }
  if (mediaCall) mediaCall.close();
  if (dataConn) dataConn.close();
  if (peer) peer.destroy();
  if (localAgentWs) localAgentWs.close();

  remoteVideo.srcObject = null;
  remoteCursor.classList.add('hidden');
  viewerPanel.classList.add('hidden');
  setupPanel.classList.remove('hidden');
  document.getElementById('host-info').classList.add('hidden');
  document.getElementById('btn-start-host').classList.remove('hidden');
  updateStatus('未接続', 'disconnected');
}

document.getElementById('btn-stop-host').addEventListener('click', cleanup);
document.getElementById('btn-disconnect').addEventListener('click', cleanup);

document.getElementById('btn-fullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) {
    videoContainer.requestFullscreen();
  } else {
    document.exitFullscreen();
  }
});
