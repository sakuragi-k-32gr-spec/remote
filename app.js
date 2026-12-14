// グローバル変数
let peer = null;
let localStream = null;
let dataConn = null;
let mediaCall = null;
let localAgentWs = null; // ローカルのPythonエージェント用WebSocket
let isHost = false;
let lastMoveTime = 0;

// DOM要素
const statusBadge = document.getElementById('status-badge');
const setupPanel = document.getElementById('setup-panel');
const viewerPanel = document.getElementById('viewer-panel');
const remoteVideo = document.getElementById('remote-video');
const videoContainer = document.getElementById('video-container');
const remoteCursor = document.getElementById('remote-cursor');
const chatLog = document.getElementById('chat-log');

// 映像エリアにキーボードフォーカスを当てられるように設定
videoContainer.setAttribute('tabindex', '0');

function initPeer(customId = null) {
  return new Peer(customId, {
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

// ローカルのPythonエージェントへ接続試行（ホスト側専用）
function connectLocalAgent() {
  try {
    localAgentWs = new WebSocket('ws://127.0.0.1:8765');
    localAgentWs.onopen = () => {
      appendLog('システム', '✅ Python操作エージェントと接続しました（OS全体操作が有効）');
    };
    localAgentWs.onerror = () => {
      appendLog('システム', 'ℹ️ Pythonエージェント未検出のため、ポインター表示モードで動作します。');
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
// 1. ホスト側（画面を見せる側）の処理
// ==========================================
document.getElementById('btn-start-host').addEventListener('click', async () => {
  try {
    // ※OS全体の操作を行うため、共有選択画面では必ず「画面全体」を選択してください
    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30 },
      audio: true
    });

    isHost = true;
    connectLocalAgent();
    peer = initPeer();

    peer.on('open', (id) => {
      document.getElementById('my-peer-id').value = id;
      document.getElementById('host-info').classList.remove('hidden');
      document.getElementById('btn-start-host').classList.add('hidden');
      updateStatus('待機中 (ID発行済)', 'ready');
    });

    peer.on('connection', (conn) => {
      dataConn = conn;
      setupDataConnection();
      mediaCall = peer.call(conn.peer, localStream);

      remoteVideo.srcObject = localStream;
      remoteVideo.muted = true;
      showViewer('ホスト（画面送信中）');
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
// 2. クライアント側（画面を見る・操作する側）の処理
// ==========================================
document.getElementById('btn-connect').addEventListener('click', () => {
  const targetId = document.getElementById('target-peer-id').value.trim();
  if (!targetId) return alert('接続IDを入力してください。');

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
        showViewer('クライアント（リモート操作中）');
        updateStatus('接続中', 'connected');
        videoContainer.focus(); // キーボード入力を受け付けるためフォーカス
      });
    });
  });

  peer.on('error', (err) => {
    alert('接続エラー: ' + err.type);
    cleanup();
  });
});

// ==========================================
// 3. データ通信（チャット & OS遠隔操作イベント）
// ==========================================
function setupDataConnection() {
  dataConn.on('open', () => {
    appendLog('システム', 'P2Pデータチャネルが接続されました。');
  });

  dataConn.on('data', (data) => {
    if (data.type === 'chat') {
      appendLog('相手', data.text);
      return;
    }

    // ホスト側での操作イベント受信処理
    if (isHost && data.type === 'control') {
      // Pythonエージェントが繋がっていればOSを直接操作
      if (localAgentWs && localAgentWs.readyState === WebSocket.OPEN) {
        localAgentWs.send(JSON.stringify(data));
      } 
      // 繋がっていない場合は仮想ポインターを動かす（フォールバック）
      else if (data.action === 'mousemove' || data.action === 'mousedown') {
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

// 映像上の正確な相対座標（0.0〜1.0）を計算するヘルパー（黒帯のズレを補正）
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

// --- クライアント側：マウス＆キーボードイベント送信 ---
videoContainer.addEventListener('mousemove', (e) => {
  const now = Date.now();
  if (now - lastMoveTime < 25) return; // 通信過多を防ぐため約40fpsに間引き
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

// 右クリックメニュー抑制
videoContainer.addEventListener('contextmenu', (e) => {
  if (!isHost) e.preventDefault();
});

// ホイールスクロール
videoContainer.addEventListener('wheel', (e) => {
  if (isHost) return;
  e.preventDefault();
  sendControl({ action: 'wheel', deltaY: e.deltaY });
}, { passive: false });

// キーボード入力（映像エリアにフォーカスがある時のみ送信）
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

// チャット送信
document.getElementById('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text || !dataConn || !dataConn.open) return;

  dataConn.send({ type: 'chat', text });
  appendLog('自分', text);
  input.value = '';
});

// ==========================================
// 4. UI制御・切断処理
// ==========================================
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
