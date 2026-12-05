PYTHON ?= python3

.PHONY: help icons lint test check package clean

help:
	@echo "Video Speed Controller — Project Commands"
	@echo "  make icons    Regenerate extension PNG icons (16, 48, 128)"
	@echo "  make lint     Run manifest, asset, and static JS checks"
	@echo "  make test     Run full headless Chromium test suite"
	@echo "  make check    Run lint + test"
	@echo "  make package  Build distributable ZIP archive in dist/"
	@echo "  make clean    Remove dist/ and temporary caches"

icons:
	$(PYTHON) scripts/generate_icons.py

lint:
	$(PYTHON) scripts/lint.py

test:
	$(PYTHON) tests/verify_extension.py

check: lint test

package: check
	$(PYTHON) scripts/package.py

clean:
	rm -rf dist __pycache__ scripts/__pycache__ tests/__pycache__
