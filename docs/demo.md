# Running a public demo

A demo server shows InvizoCRM to strangers. Each visitor gets a workspace with invented homes and people, beside an
example agency website with the chat on it. A day later the workspace is deleted.

Use a database that nobody works with: demo mode deletes workspaces. There are three ways to run it.

- **A server of its own.** The demo takes ports 80 and 443 and gets its own certificate.
- **Behind an nginx that is already there.** The other sites on that server keep running as they are.
- **In Coolify.** One file, with an image that is already built.

## What you need

- Docker 28 or newer with its Compose plugin (2.24.4 or newer). Older versions of Docker can let computers in the same local
  network reach a port that listens only on `127.0.0.1`.
- A host name that leads to the server, for example `demo.example.com`.
- About 1.5 GB of free memory for the running demo, and 5 GB of free disk space. These figures leave some room over what was
  measured, see below. Building the image needs more: 4 GB of memory and 10 GB of disk space. It can be built elsewhere.

### What was measured

On 26 December 2026, with Docker Desktop on an Apple M series computer (arm64). An Intel or AMD server was not measured.

| | Memory |
| --- | --- |
| Just started, nobody there | 575 MB |
| 40 visitors who open a page every half second | 1.1 GB at the highest |

In the second case the demo answered 45 pages a second, half of them within 0.3 seconds and 95 of 100 within 0.6 seconds. The
application was held to one processor. The database was 24 MB large with 83 workspaces, 80 MB with its own
files. The image of the application takes 1.4 GB on the disk; the images of the database, queue and storage come on top.

## A server of its own

Open ports 80 and 443 to the internet. Close every other port except the one you manage the server with.

1. Get the source of the release and go into its folder.
2. Run `./bin/setup`. It writes `.env` with new random keys.
3. Add these lines to `.env`, with your own host name:

   ```sh
   DEMO_HOST=demo.example.com
   COMPOSE_FILE=compose.yaml:compose.demo.yaml
   ```

4. Start everything with `docker compose up -d --build --wait`.
5. Open the address. The proxy gets the certificate for HTTPS by itself on the first start.

## Behind an nginx that is already there

The demo then listens only on `127.0.0.1`, on one port, and nginx passes the visitors on.

1. Get the source of the release into a folder of its own and run `./bin/setup` there.
2. Add these lines to `.env`. Choose a port that is free on the server:

   ```sh
   DEMO_HOST=demo.example.com
   DEMO_PORT=47080
   COMPOSE_PROJECT_NAME=invizocrm-demo
   COMPOSE_FILE=compose.yaml:compose.demo.yaml:compose.demo-nginx.yaml
   ```

   The project name keeps the containers, networks and volumes of the demo apart from everything else on the server.
3. Start everything with `docker compose up -d --build --wait`, or bring the image from another computer, see below.
4. Copy `docker/demo/nginx.example.conf` to `/etc/nginx/conf.d/invizocrm-demo.conf`. Put your host name and port into it. This is
   its main part:

   ```nginx
   server {
       listen 80;
       listen [::]:80;
       server_name demo.example.com;

       location / {
           proxy_pass http://127.0.0.1:47080;
           proxy_http_version 1.1;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $remote_addr;
           proxy_buffering off;
           proxy_read_timeout 1h;
       }
   }
   ```

5. Check and load it, then get the certificate:

   ```sh
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d demo.example.com
   ```

   certbot adds the certificate and the redirect from http to the same file. The demo works only over https.

**The address of the visitor.** The demo counts its limits by the address in `X-Forwarded-For`, and believes it only from this
nginx. Keep `$remote_addr` in that line. With `$proxy_add_x_forwarded_for` nginx would pass on what the visitor sent as well.
Without the line the demo answers every request with status 502 and says why.

To see that it holds, start the demo with a made-up address four times. The first three answer 200, the fourth 429:

```sh
for n in 1 2 3 4; do
  curl -s -o /dev/null -w '%{http_code}\n' https://demo.example.com/api/auth/demo/start \
    -H 'Content-Type: application/json' -H 'Origin: https://demo.example.com' \
    -H "X-Forwarded-For: 203.0.113.$n" -d '{"timeZone":"UTC"}'
done
```

This uses up the starts of your own address for a day.

## In Coolify

1. Add a resource from the public repository `https://github.com/Invizo/invizocrm`, branch `main`, with the build pack Docker
   Compose and the file `/compose.coolify-demo.yaml`.
2. Give the service `web` its domain with the port, for example `https://demo.example.com:8080`. The other services get none.
3. Add the environment variable `DEMO_HOST`, for example `demo.example.com`.
4. Deploy. The keys are made at the first start and stay in a volume, so there is nothing to enter.

The proxy of Coolify reports the visitor's address by itself. Coolify puts all containers of the demo into one network with a way to
the internet. The application itself still connects only to its own database, queue and storage.

### Limits for memory and processors

Each container has a limit for memory, processors and processes, so a flood on the demo cannot take everything from the other sites.
Together they may use at most about 3.5 GB of memory, and they give way when other programs need the processor. The limits stand in
`compose.demo.yaml`. The data of the demo has no limit on the disk, apart from `DEMO_DATABASE_MB` and the number of workspaces.

### Build the image on another computer

A build takes much memory and would slow the other sites down. Build it in the same source folder on another computer, for the
processor of the server (`linux/amd64` for Intel and AMD, `linux/arm64` for ARM):

```sh
docker build --platform linux/amd64 -t invizocrm:demo .
docker save invizocrm:demo | gzip > invizocrm-demo.tar.gz
scp invizocrm-demo.tar.gz you@server.example.com:
```

On the server, in the folder of the demo:

```sh
docker load -i ~/invizocrm-demo.tar.gz
docker compose up -d --no-build --wait
```

An image for another kind of processor than the one that builds it takes much longer. This has not been tried yet for this project.

## Settings

Do not fill in keys, mail servers or client IDs. The server refuses to start in demo mode when some of them are set.

The file `compose.demo.yaml` sets `DEMO_MODE`, `APP_URL` and `STORAGE_PUBLIC_URL`. These may go into `.env`:

| Setting | Without it | Meaning |
| --- | --- | --- |
| `DEMO_HOST` | Required | Host name of the demo |
| `DEMO_PORT` | 47080 | Port on `127.0.0.1`, only behind an existing nginx |
| `DEMO_IMAGE` | invizocrm:demo | Name of the image |
| `DEMO_WORKSPACES` | 100 | Most workspaces at one time |
| `DEMO_STARTS_PER_DAY` | 300 | Most new workspaces a day |
| `DEMO_CHAT_PER_DAY` | 3000 | Most answers of the chat a day |
| `DEMO_DATABASE_MB` | 3000 | Size of the database at which nobody can write any more |

One address can start three workspaces a day. A workspace gets 60 chat answers a day. After that the chat says so and
names the recorded conversation.

## What keeps it closed

- Demo mode starts only with the whole phrase `everything-is-deleted-after-a-day`, and never on a database that has a
  real workspace or a real account. The other way round, a normal installation does not start on the database of a demo.
- Only the listed actions work. Sign-up, uploads, exports, imports, keys, mail servers, webhooks, calendars, mailboxes,
  portals, AI apps and the API for programs are refused before the application sees the request.
- No email and no message is sent. The chat is a script, not an AI service.
- The application may connect only to its own database, queue and storage. In `compose.demo.yaml` its network also has no
  way to the internet. Only the proxy has one.
- Requests are limited per address, and a request may carry at most 32,000 bytes.
- Every answer asks search engines not to index it.

Do not put another proxy or a delivery network such as Cloudflare in front of either way. The limits count by the address that
the first proxy sees, so many visitors would share one limit.

## Look after it

- `docker compose logs app worker` shows what went wrong.
- `https://demo.example.com/api/health` answers with status 200 while the application works. `worker` in the answer must be `true`,
  because the worker deletes the old workspaces.
- Watch the free disk space of the server, as with any other.
- To start again with an empty demo, run `docker compose down --volumes` and start it again. This
  deletes everything in the demo, so look twice that the folder is the one of the demo.
- A backup is not needed. Nothing in a demo is meant to last.
