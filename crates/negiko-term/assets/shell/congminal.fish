status is-interactive; or return
set -q CONGMINAL_FISH_INTEGRATION; and return
set -g CONGMINAL_FISH_INTEGRATION 1

function _congminal_preexec --on-event fish_preexec
    printf '\033]133;E;%s\007\033]133;C\007' (string replace -ra '[[:cntrl:]]' ' ' -- "$argv[1]")
end
function _congminal_postexec --on-event fish_postexec
    printf '\033]133;D;%d\007' $status
end

# Preserve the user's prompt. Fish URL-escapes '/' as well, so put it back.
functions -c fish_prompt _congminal_user_prompt
function fish_prompt
    set -l last_status $status
    set -l dir (string escape --style=url -- "$PWD" | string replace -ai '%2F' '/')
    printf '\033]7;file://%s\007\033]133;A\007' "$dir"
    _congminal_restore_status $last_status
    _congminal_user_prompt
    printf '\033]133;B\007'
end
function _congminal_restore_status
    return $argv[1]
end
