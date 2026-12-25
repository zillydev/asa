.PHONY: test lint

test: lint
	node --test test/*.test.mjs
	cd sync && go test .

lint:
	for file in scripts/*.js; do node --check "$$file" || exit 1; done
