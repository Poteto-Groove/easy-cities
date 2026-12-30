-- 規約（terms.html の4章）を守らない人のログインを止めた理由。止めていなければ NULL。
-- account は他人のアカウント、load は負荷、exploit は弱点の悪用、law は法律。
ALTER TABLE accounts ADD COLUMN suspended TEXT CHECK (suspended IN ('account', 'load', 'exploit', 'law'));
