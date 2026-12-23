# The client's payment provider, unchanged. It keeps its records in memory, so it has its own image and release.
FROM python:3.12-alpine
WORKDIR /mock
COPY mock/mock_payments.py ./
USER nobody
ENV PORT=9000 PYTHONUNBUFFERED=1
CMD ["python3", "mock_payments.py"]
