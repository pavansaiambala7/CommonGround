# Putting it on a server

On a laptop nothing here is needed: see the [README](../README.md).

## What you need

- A Linux server with a public IP address, Docker with the compose plugin, 2 CPU cores and 4 GB of memory.
  A static host (Vercel, Netlify, GitHub Pages) does not work: the product needs open sockets, UDP video and files that stay.
- A domain name whose A record points at the server. Phones share GPS only over https, and the certificate needs a name.
- Open in the firewall: **80/tcp, 443/tcp, 8189/udp, 8189/tcp**. Nothing else.

## Start it

On the server, in the project folder:

```bash
scripts/deploy.sh init incident.example.com 203.0.113.7   # your domain, your public IP. Prints the password once
scripts/deploy.sh up                                      # builds, starts, gets the certificate
scripts/deploy.sh check                                   # up, and closed where it should be?
```

Open `https://incident.example.com`, sign in as `operator`, start an incident, share the invite link.

| Who | Can open |
|---|---|
| Anyone with an invite or review link | That incident, nothing else. No password |
| The operator | Cockpit, control panel, starting incidents, flying drones |

Update: `git pull`, then `scripts/deploy.sh up`. Open pages reconnect by themselves.
Stop: `scripts/deploy.sh down`. Back up the folder `data/`: it holds every record and photo.

## Know before you rely on it

- One server, no spare. If it stops, the incident page stops; the records are on disk.
- One operator password for everyone who runs incidents. No separate accounts.
- An invite link works until the incident ends and cannot be replaced. There is no limit on how often someone may try to connect.
- Video needs port 8189. Networks that block it show no video; the rest works. A TURN server would solve that.
- Drones are simulated. The map is OpenStreetMap's free service, meant for light use; get your own tile provider for real traffic.
- Injected bugs are always off here, whatever `BUG_FLAGS` says.
