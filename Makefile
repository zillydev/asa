.PHONY: test lint

test: lint
	node --test test/*.test.mjs

lint:
	for file in scripts/*.js; do node --check "$$file" || exit 1; done
