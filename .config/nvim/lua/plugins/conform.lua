return {
  {
    'stevearc/conform.nvim',
    lazy = false,
    opts = {
      notify_on_error = false,
      format_on_save = function(bufnr)
        if vim.bo[bufnr].filetype == 'gdscript' then
          return
        end
        local disable_filetypes = { yaml = true, c = true }
        return {
          timeout_ms = 500,
          lsp_fallback = not disable_filetypes[vim.bo[bufnr].filetype],
        }
      end,
      formatters_by_ft = {
        gdscript = { 'gdformat' },
        lua = { 'stylua' },
        python = { 'isort', 'black' },
        go = { 'gci', 'gofmt', 'goimports' },
        rust = { 'rustfmt' },
      },
    },
  },
}

-- vim: ts=2 sts=2 sw=2 et
