FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 bash && rm -rf /var/lib/apt/lists/*
COPY runner.py changes.py /
USER 10001:10001
ENTRYPOINT ["python3","-I","/runner.py"]
