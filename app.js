let peer = null;
let localStream = null;
let dataConn = null;
let mediaCall = null;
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

// ==========================================
// 0. 固定IDの生成と読み込み
// ==========================================
function loadSavedIds() {
  let savedHostId = localStorage.getItem('p2p_fixed_host_id');
  if (!savedHostId) {
    savedHostId = 'pc-' + Math.random().toString(36).substring(2, 10);
    localStorage.setItem('p2p_fixed_host_id', savedHostId);
  }
  fixedHostIdInput.value = savedHostId;

  const savedTargetId = localStorage.getItem('p2p_last_target_id');
  if (savedTargetId) {
    targetPeerIdInput.value = savedTargetId;
  }
}
loadSavedIds();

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

// Web Audio APIによる通知音（外部音声ファイル不要）
function playBeep(freq = 880, duration = 0.12) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch (e) {}
}

// ログ表示（URL自動リンク＆ワンクリックコピーボタン付き）
function appendLog(sender, text, allowCopy = false) {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = `[${time}] ${sender}:`;
  div.appendChild(meta);

  // URL判定
  if (/^https?:\/\/\S+$/i.test(text)) {
    const link = document.createElement('a');
    link.href = text;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = text;
    div.appendChild(link);
  } else {
    const content = document.createElement('span');
    content.textContent = text;
    div.appendChild(content);
  }

  if (allowCopy) {
    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn btn-xs';
    copyBtn.textContent = 'コピー';
    copyBtn.onclick = () => {
      navigator.clipboard.writeText(text);
      copyBtn.textContent = 'コピー済!';
      setTimeout(() => (copyBtn.textContent = 'コピー'), 1500);
    };
    div.appendChild(copyBtn);
  }

  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

// ==========================================
// 1. ホスト側（画面を見せる側）の処理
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
    peer = initPeer(hostId);

    peer.on('error', (err) => {
      if (err.type === 'unavailable-id') {
        alert(`ID「${hostId}」は現在使用中です。別のIDに変更して保存してください。`);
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
      playBeep(660, 0.2);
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
// 2. クライアント側（見る・操作指示する側）の処理
// ==========================================
document.getElementById('btn-connect').addEventListener('click', () => {
  const targetId = targetPeerIdInput.value.trim();
  if (!targetId) return alert('接続IDを入力してください。');
  localStorage.setItem('p2p_last_target_id', targetId);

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
      });
    });
  });

  peer.on('error', (err) => {
    alert('接続エラー: ' + err.type + '\nホスト側が「画面共有を開始」しているか確認してください。');
    cleanup();
  });
});

// ==========================================
// 3. データ通信（ポインター・クリック波紋・テキスト転送）
// ==========================================
function setupDataConnection() {
  dataConn.on('open', () => {
    appendLog('システム', 'P2Pデータ接続が完了しました。画面上をクリックすると相手にポインターと波紋が表示されます。');
  });

  dataConn.on('data', (data) => {
    if (data.type === 'chat') {
      appendLog('相手', data.text, true);
      playBeep(520, 0.1);
    } else if (data.type === 'ping') {
      playBeep(1046, 0.25);
      appendLog('システム', '🔔 相手が呼び出し音を鳴らしました');
    } else if (data.type === 'pointer') {
      remoteCursor.classList.remove('hidden');
      remoteCursor.style.left = `${data.x * 100}%`;
      remoteCursor.style.top = `${data.y * 100}%`;

      if (data.click) {
        const ripple = remoteCursor.querySelector('.cursor-ripple');
        ripple.classList.remove('animate');
        void ripple.offsetWidth; // アニメーション再トリガー
        ripple.classList.add('animate');
        playBeep(880, 0.08);
      }
    }
  });

  dataConn.on('close', () => {
    alert('相手との接続が切れました。');
    cleanup();
  });
}

// 映像上の正確な相対座標（0.0〜1.0）を計算
function getNormalizedCoords(e) {
  const rect = remoteVideo.getBoundingClientRect();
  if (!remoteVideo.videoWidth || !remoteVideo.videoHeight) {
    return {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height
    };
  }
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

// クライアント側：マウス移動＆クリック送信
videoContainer.addEventListener('mousemove', (e) => {
  if (isHost || !dataConn || !dataConn.open) return;
  const now = Date.now();
  if (now - lastMoveTime < 25) return;
  lastMoveTime = now;
  const { x, y } = getNormalizedCoords(e);
  dataConn.send({ type: 'pointer', x, y, click: false });
});

videoContainer.addEventListener('mousedown', (e) => {
  if (isHost || !dataConn || !dataConn.open) return;
  const { x, y } = getNormalizedCoords(e);
  dataConn.send({ type: 'pointer', x, y, click: true });
});

// 呼び出し音ボタン
document.getElementById('btn-ping').addEventListener('click', () => {
  if (dataConn && dataConn.open) {
    dataConn.send({ type: 'ping' });
    appendLog('自分', '🔔 呼び出し音を送信しました');
  }
});

// チャット・URL送信
document.getElementById('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text || !dataConn || !dataConn.open) return;

  dataConn.send({ type: 'chat', text });
  appendLog('自分', text, true);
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
