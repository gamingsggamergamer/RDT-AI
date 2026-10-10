<?php
declare(strict_types=1);

// One backend endpoint: authentication, chat history, coupons, and AI relay.
$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
if (session_status() !== PHP_SESSION_ACTIVE) {
    session_name('rdtai_session');
    session_set_cookie_params([
        'lifetime' => 0, 'path' => '/', 'secure' => $isHttps,
        'httponly' => true, 'samesite' => 'Lax'
    ]);
    session_start();
}

const PRO_MODELS = ['gpt-6-astra', 'gpt-6.1-sol'];
const MODELS = [
    'gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-sol',
    'gpt-5.6-terra','gpt-5.6-luna','gpt-5.5','codex-auto-review',
    'gemini-3.8-flash','gemini-3.7-flash','gemini-3.6-flash',
    'gemini-3.5-flash-lite','gemini-3.1-pro','gemini-3.1-flash-lite',
    'gemini-3-flash','grok-4.7','grok-4.6','grok-4.5','glm-5.3','glm-5.3-flash'
];
const COUPON_CODE = 'WORK26';
const COUPON_CREDIT = 25.00;

function respond(array $data, int $status = 200): never {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}
function body(): array {
    $data = json_decode(file_get_contents('php://input') ?: '', true);
    if (!is_array($data)) respond(['error' => 'Invalid JSON request body.'], 400);
    return $data;
}
function envv(string $key, string $default = ''): string {
    $value = getenv($key);
    return $value === false ? $default : trim($value);
}
function db(): PDO {
    static $pdo = null;
    if ($pdo instanceof PDO) return $pdo;

    $url = envv('DATABASE_URL');
    if ($url === '') respond(['error' => 'Render is missing the DATABASE_URL setting.'], 500);
    $parts = parse_url($url);
    if (!is_array($parts) || empty($parts['host']) || empty($parts['path'])) {
        respond(['error' => 'DATABASE_URL is not a valid PostgreSQL connection URL.'], 500);
    }
    $host = $parts['host'];
    $port = $parts['port'] ?? 5432;
    $dbname = ltrim($parts['path'], '/');
    $user = rawurldecode($parts['user'] ?? '');
    $pass = rawurldecode($parts['pass'] ?? '');
    $dsn = "pgsql:host={$host};port={$port};dbname={$dbname};sslmode=require";
    $pdo = new PDO($dsn, $user, $pass, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    initialize_schema($pdo);
    return $pdo;
}
function initialize_schema(PDO $pdo): void {
    // Safe for startup/repeated requests: never drops or truncates data.
    $sql = [
        "CREATE TABLE IF NOT EXISTS users (
            id BIGSERIAL PRIMARY KEY,
            email VARCHAR(190) NOT NULL UNIQUE,
            password_hash VARCHAR(255) NOT NULL,
            is_pro BOOLEAN NOT NULL DEFAULT FALSE,
            pro_until TIMESTAMPTZ NULL,
            credit NUMERIC(12,2) NOT NULL DEFAULT 0.00,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )",
        "CREATE TABLE IF NOT EXISTS coupon_redemptions (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            coupon_code VARCHAR(50) NOT NULL,
            redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE(user_id, coupon_code)
        )",
        "CREATE TABLE IF NOT EXISTS chats (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title VARCHAR(180) NOT NULL DEFAULT 'New chat',
            model VARCHAR(100) NOT NULL DEFAULT 'gpt-5.5',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )",
        "CREATE INDEX IF NOT EXISTS chats_user_recent_idx ON chats(user_id, updated_at DESC)",
        "CREATE TABLE IF NOT EXISTS chat_messages (
            id BIGSERIAL PRIMARY KEY,
            chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role VARCHAR(10) NOT NULL CHECK (role IN ('user','assistant')),
            content TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )",
        "CREATE INDEX IF NOT EXISTS chat_messages_order_idx ON chat_messages(chat_id, id)"
    ];
    foreach ($sql as $statement) $pdo->exec($statement);
}
function current_user(): ?array {
    if (empty($_SESSION['user_id'])) return null;
    $stmt = db()->prepare('SELECT id,email,is_pro,pro_until,credit FROM users WHERE id=? LIMIT 1');
    $stmt->execute([(int)$_SESSION['user_id']]);
    $u = $stmt->fetch();
    if (!$u) { unset($_SESSION['user_id']); return null; }
    $u['is_pro'] = (bool)$u['is_pro'] && !empty($u['pro_until']) && strtotime((string)$u['pro_until']) > time();
    $u['credit'] = (float)$u['credit'];
    return $u;
}
function require_user(): array {
    $u = current_user();
    if (!$u) respond(['error' => 'Your session is not signed in. Please sign in again.', 'code' => 'LOGIN_REQUIRED'], 401);
    return $u;
}
function require_post(): void {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') respond(['error' => 'POST required.'], 405);
}
function relay(array $payload, int $timeout = 120): array {
    $key = envv('RELAY_API_KEY');
    $base = rtrim(envv('API_BASE', 'https://codex-relay.codes/v1'), '/');
    if ($key === '') respond(['error' => 'Render is missing the RELAY_API_KEY setting.'], 500);
    if (!function_exists('curl_init')) respond(['error' => 'PHP cURL extension is unavailable.'], 500);
    $ch = curl_init($base . '/chat/completions');
    curl_setopt_array($ch, [
        CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 15, CURLOPT_TIMEOUT => $timeout,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer ' . $key],
        CURLOPT_POSTFIELDS => json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE)
    ]);
    $raw = curl_exec($ch);
    $error = curl_error($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($raw === false) { error_log('RDT-AI relay cURL: ' . $error); respond(['error' => 'Could not connect to the AI relay.'], 502); }
    $data = json_decode($raw, true);
    if (!is_array($data)) { error_log('RDT-AI relay returned invalid JSON; HTTP ' . $status); respond(['error' => 'The AI relay returned an empty or invalid response.'], 502); }
    if ($status < 200 || $status >= 300) respond(['error' => (string)($data['error']['message'] ?? $data['message'] ?? ('AI relay HTTP ' . $status))], 502);
    $content = $data['choices'][0]['message']['content'] ?? null;
    if (!is_string($content) || trim($content) === '') respond(['error' => 'The AI returned no text. Please retry.'], 502);
    return ['content' => $content];
}

require_post();
$input = body();
$action = (string)($input['action'] ?? 'chat');
try {
    $pdo = db();

    // Authentication, account, coupon, and trial actions.
    if (in_array($action, ['register','login','status','logout','trial','redeem'], true)) {
        if ($action === 'status') {
            $u = current_user();
            respond(['logged_in' => (bool)$u, 'user' => $u]);
        }
        if ($action === 'logout') {
            $_SESSION = [];
            if (ini_get('session.use_cookies')) {
                $p = session_get_cookie_params();
                setcookie(session_name(), '', ['expires'=>time()-42000,'path'=>$p['path'],'secure'=>$p['secure'],'httponly'=>$p['httponly'],'samesite'=>'Lax']);
            }
            session_destroy(); respond(['success'=>true]);
        }
        if ($action === 'register' || $action === 'login') {
            $email = strtolower(trim((string)($input['email'] ?? '')));
            $password = (string)($input['password'] ?? '');
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) respond(['error'=>'Enter a valid email address.'], 422);
            if (strlen($password) < 8) respond(['error'=>'Password must contain at least 8 characters.'], 422);
            if ($action === 'register') {
                try {
                    $stmt = $pdo->prepare('INSERT INTO users(email,password_hash) VALUES(?,?) RETURNING id');
                    $stmt->execute([$email, password_hash($password, PASSWORD_DEFAULT)]);
                    $id = (int)$stmt->fetchColumn();
                } catch (PDOException $e) {
                    if ($e->getCode() === '23505') respond(['error'=>'That email already has an account.'], 409);
                    throw $e;
                }
            } else {
                $stmt = $pdo->prepare('SELECT id,password_hash FROM users WHERE email=? LIMIT 1');
                $stmt->execute([$email]); $row = $stmt->fetch();
                if (!$row || !password_verify($password, $row['password_hash'])) respond(['error'=>'Incorrect email or password.'], 401);
                $id = (int)$row['id'];
            }
            session_regenerate_id(true); $_SESSION['user_id'] = $id;
            respond(['success'=>true,'user'=>current_user()]);
        }
        $u = require_user();
        if ($action === 'trial') {
            if ($u['is_pro']) respond(['error'=>'Your account already has active Pro access.'], 409);
            $stmt = $pdo->prepare("UPDATE users SET is_pro=TRUE, pro_until=NOW() + INTERVAL '3 days' WHERE id=?");
            $stmt->execute([$u['id']]); respond(['success'=>true,'message'=>'Your three-day Pro trial is active.']);
        }
        if ($action === 'redeem') {
            $code = strtoupper(trim((string)($input['code'] ?? '')));
            if (!hash_equals(COUPON_CODE, $code)) respond(['error'=>'That coupon code is invalid.'], 400);
            $pdo->beginTransaction();
            try {
                $stmt = $pdo->prepare('INSERT INTO coupon_redemptions(user_id,coupon_code) VALUES(?,?)');
                $stmt->execute([$u['id'], COUPON_CODE]);
                $stmt = $pdo->prepare('UPDATE users SET credit=credit+? WHERE id=?');
                $stmt->execute([COUPON_CREDIT, $u['id']]); $pdo->commit();
            } catch (PDOException $e) {
                if ($pdo->inTransaction()) $pdo->rollBack();
                if ($e->getCode() === '23505') respond(['error'=>'This account has already redeemed WORK26.'], 409);
                throw $e;
            }
            respond(['success'=>true,'credited'=>COUPON_CREDIT]);
        }
    }

    // Chat history actions.
    if (in_array($action, ['list','get','title','delete'], true)) {
        $u = require_user();
        if ($action === 'list') {
            $stmt = $pdo->prepare('SELECT id,title,model,updated_at FROM chats WHERE user_id=? ORDER BY updated_at DESC LIMIT 100');
            $stmt->execute([$u['id']]); respond(['chats'=>$stmt->fetchAll()]);
        }
        $id = filter_var($input['chat_id'] ?? null, FILTER_VALIDATE_INT);
        if (!$id) respond(['error'=>'Invalid chat ID.'], 400);
        if ($action === 'get') {
            $stmt = $pdo->prepare('SELECT id,title,model FROM chats WHERE id=? AND user_id=?');
            $stmt->execute([$id,$u['id']]); $chat = $stmt->fetch();
            if (!$chat) respond(['error'=>'Chat not found.'], 404);
            $stmt = $pdo->prepare('SELECT role,content FROM chat_messages WHERE chat_id=? AND user_id=? ORDER BY id ASC');
            $stmt->execute([$id,$u['id']]); respond(['chat'=>$chat,'messages'=>$stmt->fetchAll()]);
        }
        if ($action === 'title') {
            $title = trim((string)($input['title'] ?? ''));
            if ($title === '') respond(['error'=>'A chat title is required.'], 400);
            $title = mb_substr($title,0,180,'UTF-8');
            $stmt = $pdo->prepare('UPDATE chats SET title=?,updated_at=NOW() WHERE id=? AND user_id=?');
            $stmt->execute([$title,$id,$u['id']]); respond(['success'=>true,'title'=>$title]);
        }
        if ($action === 'delete') {
            $stmt = $pdo->prepare('DELETE FROM chats WHERE id=? AND user_id=?'); $stmt->execute([$id,$u['id']]);
            respond(['success'=>true]);
        }
    }

    // Title generation uses the AI relay but doesn't create another chat.
    if (($input['task'] ?? '') === 'title') {
        $u = require_user(); $model = (string)($input['model'] ?? 'gpt-5.5');
        if (!in_array($model, MODELS, true)) $model = 'gpt-5.5';
        if (in_array($model, PRO_MODELS, true) && !$u['is_pro']) $model = 'gpt-5.5';
        $msgs = $input['messages'] ?? [];
        if (!is_array($msgs) || !$msgs) respond(['error'=>'Title messages are required.'], 400);
        $result = relay(['model'=>$model,'messages'=>$msgs,'reasoning_effort'=>'low'],45);
        respond(['success'=>true,'content'=>trim($result['content'])]);
    }

    // AI chat. No action is sent by the existing frontend, so it defaults to chat.
    if ($action !== 'chat') respond(['error'=>'Unknown action.'], 400);
    $u = require_user();
    $model = (string)($input['model'] ?? '');
    $effort = (string)($input['effort'] ?? 'medium');
    $messages = $input['messages'] ?? [];
    $chatId = filter_var($input['chat_id'] ?? null, FILTER_VALIDATE_INT) ?: null;
    if (!in_array($model, MODELS, true)) respond(['error'=>'Unknown model selected.'], 400);
    if (in_array($model, PRO_MODELS, true) && !$u['is_pro']) respond(['error'=>'Available for RDT-AI Pro.','code'=>'PRO_REQUIRED'], 403);
    if (!in_array($effort,['low','medium','high'],true)) $effort='medium';
    if (!is_array($messages) || count($messages)<1 || count($messages)>50) respond(['error'=>'Invalid conversation history.'],400);
    $clean=[];
    foreach ($messages as $m) {
        if (!is_array($m) || !in_array(($m['role']??''),['user','assistant','system'],true) || !is_string($m['content']??null)) respond(['error'=>'Invalid message format.'],400);
        $clean[]=['role'=>$m['role'],'content'=>mb_substr($m['content'],0,20000,'UTF-8')];
    }
    if ($chatId) {
        $stmt=$pdo->prepare('SELECT id FROM chats WHERE id=? AND user_id=?'); $stmt->execute([$chatId,$u['id']]);
        if (!$stmt->fetch()) respond(['error'=>'Chat not found.'],404);
    } else {
        $stmt=$pdo->prepare('INSERT INTO chats(user_id,title,model) VALUES(?,?,?) RETURNING id');
        $stmt->execute([$u['id'],'New chat',$model]); $chatId=(int)$stmt->fetchColumn();
    }
    $lastUser=null;
    for ($i=count($clean)-1;$i>=0;$i--) if ($clean[$i]['role']==='user') { $lastUser=$clean[$i]['content']; break; }
    if ($lastUser!==null) {
        $stmt=$pdo->prepare('SELECT role,content FROM chat_messages WHERE chat_id=? AND user_id=? ORDER BY id DESC LIMIT 1');
        $stmt->execute([$chatId,$u['id']]); $last=$stmt->fetch();
        if (!$last || $last['role']!=='user' || $last['content']!==$lastUser) {
            $stmt=$pdo->prepare('INSERT INTO chat_messages(chat_id,user_id,role,content) VALUES(?,?,?,?)');
            $stmt->execute([$chatId,$u['id'],'user',$lastUser]);
        }
    }
    $payload=['model'=>$model,'messages'=>$clean];
    if (str_starts_with($model,'gpt-')) $payload['reasoning_effort']=$effort;
    $result=relay($payload);
    $stmt=$pdo->prepare('INSERT INTO chat_messages(chat_id,user_id,role,content) VALUES(?,?,?,?)');
    $stmt->execute([$chatId,$u['id'],'assistant',$result['content']]);
    $stmt=$pdo->prepare('UPDATE chats SET model=?,updated_at=NOW() WHERE id=? AND user_id=?');
    $stmt->execute([$model,$chatId,$u['id']]);
    respond(['success'=>true,'chat_id'=>(int)$chatId,'model'=>$model,'content'=>$result['content']]);
} catch (Throwable $e) {
    error_log('RDT-AI server error: '.$e->getMessage());
    respond(['error'=>'Server error. Check Render logs for details.'],500);
}
