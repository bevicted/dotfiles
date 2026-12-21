return {
  {
    'neovim/nvim-lspconfig',
    dependencies = {
      'saghen/blink.cmp',
      { 'williamboman/mason.nvim', config = true },
      'williamboman/mason-lspconfig.nvim',
      'WhoIsSethDaniel/mason-tool-installer.nvim',

      { 'j-hui/fidget.nvim', opts = {} },

      {
        'folke/lazydev.nvim',
        ft = 'lua',
        opts = {
          library = {
            { path = '${3rd}/luv/library', words = { 'vim%.uv' } },
          },
        },
      },
    },
    config = function()
      vim.lsp.config('qmlls', { cmd = { 'qmlls6' } })

      local highlight_augroup = vim.api.nvim_create_augroup('lsp-highlight', { clear = true })

      vim.api.nvim_create_autocmd('LspAttach', {
        group = vim.api.nvim_create_augroup('lsp-attach', { clear = true }),
        callback = function(event)
          local set = function(keys, func, desc)
            vim.keymap.set('n', keys, func, { buffer = event.buf, desc = 'LSP: ' .. desc })
          end

          local builtin = require 'telescope.builtin'
          set('gd', builtin.lsp_definitions, '[g]oto [d]efinition')
          set('gD', vim.lsp.buf.declaration, '[g]oto [D]eclaration')
          set('gr', builtin.lsp_references, '[g]oto [r]eferences')
          set('gI', builtin.lsp_implementations, '[g]oto [I]mplementation')
          set('gt', builtin.lsp_type_definitions, '[g]oto [t]ype definition')
          set('gs', builtin.lsp_document_symbols, '[g]oto [s]ymbol')
          set('gS', builtin.lsp_dynamic_workspace_symbols, '[g]oto workspace [S]ymbol')
          set('<leader>rn', vim.lsp.buf.rename, '[r]e[n]ame')
          set('<leader>ca', vim.lsp.buf.code_action, '[c]ode [a]ction')
          set('K', vim.lsp.buf.hover, 'Hover Documentation')
          set('L', vim.lsp.buf.signature_help, 'Signature Documentation')

          local client = vim.lsp.get_client_by_id(event.data.client_id)
          if client and client.server_capabilities.documentHighlightProvider then
            vim.api.nvim_create_autocmd({ 'CursorHold', 'CursorHoldI' }, {
              buffer = event.buf,
              group = highlight_augroup,
              callback = vim.lsp.buf.document_highlight,
            })

            vim.api.nvim_create_autocmd({ 'CursorMoved', 'CursorMovedI' }, {
              buffer = event.buf,
              group = highlight_augroup,
              callback = vim.lsp.buf.clear_references,
            })
          end

          if client and client.server_capabilities.inlayHintProvider and vim.lsp.inlay_hint then
            set('<leader>th', function()
              vim.lsp.inlay_hint.enable(not vim.lsp.inlay_hint.is_enabled())
            end, '[t]oggle inlay [h]ints')
          end
        end,
      })

      vim.api.nvim_create_autocmd('LspDetach', {
        group = vim.api.nvim_create_augroup('lsp-detach', { clear = true }),
        callback = function(event)
          vim.lsp.buf.clear_references()
          vim.api.nvim_clear_autocmds { group = 'lsp-highlight', buffer = event.buf }
        end,
      })

      local capabilities = vim.lsp.protocol.make_client_capabilities()
      capabilities = vim.tbl_deep_extend('force', capabilities, require('blink.cmp').get_lsp_capabilities())

      local servers = {
        gopls = {},
        golangci_lint_ls = {},
        bashls = {}, -- requires nodejs
        yamlls = {}, -- requires nodejs
        jdtls = {
          cmd = {
            'jdtls',
            '--java-executable',
            '/usr/lib/jvm/default/bin/java',
          },
          settings = {
            java = {
              configuration = {
                runtimes = {
                  {
                    name = 'JavaSE-1.8',
                    path = '/usr/lib/jvm/java-8-openjdk',
                    default = true,
                  },
                },
              },
            },
          },
        },
        lua_ls = {
          settings = {
            Lua = {
              completion = {
                callSnippet = 'Replace',
              },
              -- diagnostics = { disable = { 'missing-fields' } },
            },
          },
        },
      }

      require('mason').setup()

      local ensure_installed = vim.tbl_keys(servers or {})
      vim.list_extend(ensure_installed, {
        'stylua',
        'gdtoolkit',
      })
      require('mason-tool-installer').setup { ensure_installed = ensure_installed }

      for server_name, server in pairs(servers) do
        server.capabilities = vim.tbl_deep_extend('force', {}, capabilities, server.capabilities or {})
        vim.lsp.config(server_name, server)
      end

      require('mason-lspconfig').setup()
    end,
  },
}

-- vim: ts=2 sts=2 sw=2 et
