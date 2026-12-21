-- Godot must have this project open to provide its language server.
local port = os.getenv 'GDScript_Port' or '6005'
local cmd = vim.lsp.rpc.connect('127.0.0.1', tonumber(port))
local pipe = '/tmp/godot.pipe'

-- --server /tmp/godot.pipe --remote-send "<esc>:n {file}<CR>:call cursor({line},{col})<CR>"

vim.lsp.start {
  name = 'Godot',
  cmd = cmd,
  capabilities = require('blink.cmp').get_lsp_capabilities(),
  root_dir = vim.fs.root(0, { 'project.godot', '.git' }),
  on_attach = function()
    if not vim.list_contains(vim.fn.serverlist(), pipe) then
      vim.fn.serverstart(pipe)
    end
  end,
}
