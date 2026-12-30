FROM python:3.12-slim
RUN pip install --no-cache-dir workspace-mcp==2.12.0 && useradd --create-home worker
USER worker
WORKDIR /home/worker
CMD ["workspace-mcp","--transport","streamable-http","--tools","gmail","drive","docs","sheets","slides","forms","calendar","contacts"]
