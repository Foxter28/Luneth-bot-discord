# Luneth Activity Arcade — Rencana Implementasi

## Visi
Satu Discord Activity bernama **Luneth Arcade**. User masuk dari voice channel,
lalu melihat **Lobby pemilih game**. Koin Luneth hanya berubah lewat server
(database bot), tidak pernah langsung dari iframe.

## Aturan anti-bug & anti-cheat
1. Iframe tidak pernah menyentuh saldo langsung.
2. Server adalah wasit tunggal (semua hasil acak dihitung server).
3. Satu sesi per voice channel.
4. Semua operasi DB lewat `dbQueue`.

## Lobby
Voice Channel -> Activities -> "Luneth Arcade" -> Lobby ->
[Slot Mini, Coin Flip, Mines, RPG Quest]

## Fase
0. Setup Developer Portal: Activities/Embedded App, OAuth2 redirect
   `https://discord-economy-bot-3yyt.onrender.com/activity/callback`, scopes
   (`identify`, `guilds`, `guilds.members.read`, `activities.write`), bot
   permission Use Embedded Activities, Activity URL ke `.../activity`.
   Verifikasi: tombol 🚀 muncul & "Hello Luneth" tampil.
1. `/activity create` (admin) + halaman lobby statis.
2. Auth activity + endpoint `/me` + tampil saldo.
3. Lobby pilih game + routing.
4. Adaptasi Slot, Coin Flip, Mines.
5. RPG Quest v1 (kelas, ronde, boss, reward).
6. i18n ID/EN, error handling, rate limit, audit transaksi.
7. Testing menyeluruh, simulasi 50 game, deploy.

## Struktur file target
src/commands/activity.js
src/activityService.js
src/database.js (tambah tabel activity_*)
src/httpServer.js (route /activity & /api/activity/*)
src/locales/{en,id}.json
public/activity/{index.html,app.js,styles.css,games/*,assets/*}

## Skema DB baru
activity_sessions(sessionId PK, guildId, channelId, gameId, state, hostId, createdAt, updatedAt)
activity_players(sessionId, userId, joinedAt, PK(sessionId,userId))
activity_transactions(id, sessionId, userId, amount, reason, createdAt)

## Command /activity
/activity create game:<slots|coinflip|mines|rpg> channel:<voice channel>

## Endpoint API
GET  /activity                    -> public/activity/index.html
POST /api/activity/auth           -> tukar kode OAuth2
GET  /api/activity/me             -> user + saldo + bahasa
GET  /api/activity/session        -> info sesi
POST /api/activity/choose         -> pilih game
POST /api/activity/action         -> aksi game
GET  /api/activity/state          -> polling state
POST /api/activity/leave          -> keluar sesi
