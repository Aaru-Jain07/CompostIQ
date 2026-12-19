"""Vercel entry point. Every URL (pages, API, device endpoints) is rewritten here by vercel.json.
Cold start: build the labelled demo world in /tmp (about a second), then serve with the same handler as dev_server.py.
Serverless differences are handled inside the server (see config.SERVERLESS): signed sessions, request-driven simulator ticks,
polling instead of server-sent events, synchronous sandbox webhooks. For the full always-on experience run python dev_server.py."""
import os
import sys

os.environ.setdefault("COMPOSTIQ_SERVERLESS", "1")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from server import db, seed, sim  # noqa: E402
from server.api import Handler  # noqa: E402

db.init()
if seed.seed():
    sim.load()


class handler(Handler):
    pass
