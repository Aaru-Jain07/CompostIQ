"""First-run accounts. Demo logins are labelled DEMO and share one password; real deployments add users in Settings."""
from .db import q1, set_setting, tx
from .security import audit, hash_password, iso

DEMO_PASSWORD = "Compost@2026"
DEMO_USERS = [  # email, name, role, society, buyer
    ("admin@compostiq.demo", "Platform Admin (demo)", "PLATFORM_ADMIN", None, None),
    ("society@compostiq.demo", "Meera Kulkarni - Society Secretary (demo)", "SOCIETY_ADMIN", "S01", None),
    ("operator@compostiq.demo", "Ravi Patil - Compost Operator (demo)", "OPERATOR", "S01", None),
    ("operator2@compostiq.demo", "Sunita Gawde - Second Operator / checker (demo)", "OPERATOR", "S01", None),
    ("buyer@compostiq.demo", "Green Leaf Nursery (demo buyer)", "BUYER", None, "B01"),
]


def seed(force=False):
    if q1("SELECT 1 FROM users LIMIT 1") and not force:
        return False
    with tx() as c:
        for email, name, role, soc, buyer in DEMO_USERS:
            h, s = hash_password(DEMO_PASSWORD)
            c.execute("INSERT OR IGNORE INTO users(email,name,role,pwd_hash,salt,society_id,buyer_id,tour_seen,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                      (email, name, role, h, s, soc, buyer, 1, iso()))
        set_setting(c, "rules_version", "1.3.0")
        audit(c, "system", "SYSTEM", "SEEDED", "users", "demo", {"users": len(DEMO_USERS)})
    return True
