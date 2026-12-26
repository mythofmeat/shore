Feature: Unread, pinned and hidden threads
  Shore keeps track of the replies the user has not read yet in each thread, for
  all of the user's devices together. The user can also pin the threads that
  matter most, and hide the ones that are only in the way.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: A reply is unread until the user has read it or answered

    Scenario: A reply comes to a thread the user is not reading
      Given "Garden" has no unread replies
      When ada's reply in "Garden" is complete
      Then "Garden" has 1 unread reply

    Scenario: The user answers
      Given "Garden" has 2 unread replies
      When the user sends a message in "Garden"
      Then "Garden" has no unread replies

    Scenario: The thread is read on one device
      Given the user has Shore open on a phone and on a laptop
      And "Garden" has 2 unread replies
      When the user reads the thread on the phone
      Then the laptop no longer shows it as unread

    Scenario: A reply arrives just as the user reads the ones before it
      Given the user's phone shows "Garden" up to the reply of 10:00
      And a new reply was written in "Garden" at 10:01
      When the phone says that the thread was read up to 10:00
      Then "Garden" has 1 unread reply

  Rule: A reply counts once, and only if it says something

    Scenario: A reply with tool calls in it
      When ada writes a reply that says something before each of 3 tool calls and after the last one
      Then "Garden" has 1 unread reply

    Scenario: A reply goes on after it was read
      Given ada is using tools in a reply, and the user has read what there is of it so far
      When ada writes more in the same reply
      Then "Garden" has 1 unread reply

    Scenario: A reply without words
      Given "Garden" has no unread replies
      When ada's reply in "Garden" ends without any words in it
      Then "Garden" has no unread replies

    Scenario Outline: A reply that failed
      Given "Garden" has no unread replies
      When a reply that the user asked for in "Garden" fails
      Then "Garden" counts as having 1 unread reply
      And that lasts until <what the user does>

      Examples:
        | what the user does                       |
        | the user opens "Garden"                  |
        | the user sends a new message in "Garden" |

  Rule: A pinned thread comes first, and a hidden one is left out of the sidebar

    Scenario: A hidden thread is still in use
      When the user runs "shore thread set garden --hide"
      Then the web client leaves "Garden" out of the threads in its sidebar
      And the user and ada can still write in it

    Scenario Outline: A thread is either pinned or hidden
      Given "Garden" is <first>
      When the user has it <second> instead
      Then "Garden" is <second> and no longer <first>

      Examples:
        | first  | second |
        | pinned | hidden |
        | hidden | pinned |

    Scenario: Both are asked for at once
      When the user runs "shore thread set garden --pin --hide"
      Then the command fails and changes nothing

    Scenario: An archived thread can't be pinned or hidden
      Given "Garden" is archived
      When the user runs "shore thread set garden --pin"
      Then Shore refuses because the thread is archived
