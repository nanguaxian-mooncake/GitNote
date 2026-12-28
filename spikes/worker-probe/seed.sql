DELETE FROM repositories WHERE owner IN ('acme', 'other', 'probe');
INSERT INTO repositories (id, owner, name, description, stars) VALUES
  (1, 'acme', 'ai-notes', 'AI note taking tool built with Kotlin', 100),
  (2, 'acme', 'fast-ai', 'ai image tools and local inference', 50),
  (3, 'other', 'devbox', 'developer toolbox for terminal lovers', 200),
  (9000, 'probe', 'seed', 'seed row for probe', 1);
