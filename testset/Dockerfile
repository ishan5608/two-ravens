FROM python:3.11-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends git >/dev/null && rm -rf /var/lib/apt/lists/*
RUN pip install -q --no-cache-dir pytest coverage hypothesis freezegun pytest-mock pytest-subtests pytz python-dateutil PyYAML
