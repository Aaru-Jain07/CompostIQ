# CompostIQ - one small image, no dependencies beyond Python's standard library
FROM python:3.12-slim
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0 PORT=8000 PYTHONUNBUFFERED=1
EXPOSE 8000
# a fresh container loads the labelled demo world; mount /app/data to keep real data across restarts
CMD ["sh", "-c", "python dev_server.py --no-browser --port ${PORT}"]
